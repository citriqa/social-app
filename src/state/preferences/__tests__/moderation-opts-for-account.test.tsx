import {type PropsWithChildren} from 'react'
import {Client} from '@atproto/lex'
import {type ModerationPrefs} from '@bsky/sdk/moderation'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook, waitFor} from '@testing-library/react-native'

import {useLabelersDetailedInfoQuery} from '#/state/queries/labeler'
import {usePreferencesQuery} from '#/state/queries/preferences'
import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {fetchAgeAssuranceForAccount} from '#/ageAssurance/state'
import {AgeAssuranceAccess} from '#/ageAssurance/types'
import {useModerationOptsForAccount} from '../moderation-opts'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const APP_LABELER = 'did:plc:applabeler'
const BOB_LABELER = 'did:plc:boblabeler'

jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useGetAccountClients: () => () =>
    Promise.resolve({appviewClient: {}, pdsClient: {}}),
}))
jest.mock('#/state/preferences', () => ({
  useHiddenPosts: () => [],
  useLabelDefinitions: () => ({labelDefs: {}}),
}))
jest.mock('#/state/queries/labeler', () => ({
  useLabelersDetailedInfoQuery: jest.fn(),
}))
/*
 * The preference queries are stubbed; the labeler logic under them is the real
 * one, loaded on first use so that it sees these stubs.
 */
jest.mock('#/state/queries/preferences', () => {
  const actual = () =>
    jest.requireActual<typeof import('#/state/queries/preferences/moderation')>(
      '#/state/queries/preferences/moderation',
    )
  return {
    labelDefsOf: (
      ...args: Parameters<ReturnType<typeof actual>['labelDefsOf']>
    ) => actual().labelDefsOf(...args),
    useMyLabelersQuery: (
      ...args: Parameters<ReturnType<typeof actual>['useMyLabelersQuery']>
    ) => actual().useMyLabelersQuery(...args),
    usePreferencesQuery: jest.fn(),
  }
})
jest.mock('#/ageAssurance/state', () => {
  const fetchAgeAssuranceForAccount = jest.fn()
  return {
    fetchAgeAssuranceForAccount,
    ageAssuranceForAccountQueryOptions: ({did}: {did: string}) => ({
      queryKey: ['ageAssuranceForAccount', did],
      queryFn: () => fetchAgeAssuranceForAccount(),
    }),
  }
})
jest.mock('#/ageAssurance/data', () => ({}))

const bobPrefs = {
  moderationPrefs: {
    adultContentEnabled: true,
    labels: {porn: 'show'},
    labelers: [{did: BOB_LABELER, labels: {}}],
    mutedWords: [],
    hiddenPosts: [],
  } as unknown as ModerationPrefs,
}

function labeler(did: string) {
  return {
    creator: {did},
    policies: {labelValues: [], labelValueDefinitions: []},
  }
}

function setup({
  access = AgeAssuranceAccess.Full,
  labelersLoaded = true,
  labelersFailed,
}: {
  access?: AgeAssuranceAccess
  labelersLoaded?: boolean
  /** Fails reading the labelers, with `refetch` as their retry. */
  labelersFailed?: {
    error: Error
    isFetching: boolean
    refetch?: () => Promise<unknown>
  }
} = {}) {
  Client.appLabelers = [APP_LABELER] as typeof Client.appLabelers
  jest
    .mocked(usePreferencesQuery)
    .mockImplementation(
      ({accountDid} = {}) =>
        (accountDid === BOB
          ? {data: bobPrefs, isLoading: false, error: null}
          : {data: undefined, isLoading: false, error: null}) as never,
    )
  jest.mocked(useLabelersDetailedInfoQuery).mockImplementation(
    ({dids}) =>
      (labelersFailed
        ? {data: undefined, isLoading: false, ...labelersFailed}
        : {
            data: labelersLoaded ? dids.map(labeler) : undefined,
            isLoading: !labelersLoaded,
            error: null,
          }) as never,
  )
  jest.mocked(fetchAgeAssuranceForAccount).mockResolvedValue({
    state: {access},
    flags: {adultContentDisabled: access !== AgeAssuranceAccess.Full},
  } as never)

  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return renderHook(() => useModerationOptsForAccount(BOB), {wrapper})
}

beforeEach(() => jest.clearAllMocks())

describe('useModerationOptsForAccount', () => {
  it('uses another account’s own prefs and labeler definitions', async () => {
    const {result} = setup()

    await waitFor(() => expect(result.current.status).toBe('ready'))
    if (result.current.status !== 'ready') return
    expect(result.current.value.userDid).toBe(BOB)
    expect(result.current.value.prefs.adultContentEnabled).toBe(true)
    // The app's labelers apply, as they do for the current account.
    expect(Object.keys(result.current.value.labelDefs ?? {})).toEqual([
      APP_LABELER,
      BOB_LABELER,
    ])
    // So that its labelers are named, not the current account's.
    expect(
      result.current.labelers?.map(labeler => labeler.creator.did),
    ).toEqual([APP_LABELER, BOB_LABELER])
  })

  it('restricts the prefs by that account’s age assurance', async () => {
    const {result} = setup({access: AgeAssuranceAccess.Safe})

    await waitFor(() => expect(result.current.status).toBe('ready'))
    if (result.current.status !== 'ready') return
    expect(result.current.value.prefs.adultContentEnabled).toBe(false)
    expect(result.current.value.prefs.labels).toEqual(
      DEFAULT_LOGGED_OUT_LABEL_PREFERENCES,
    )
  })

  it('fails while its age assurance cannot be read, and retries it', async () => {
    jest
      .mocked(fetchAgeAssuranceForAccount)
      .mockRejectedValueOnce(new Error('offline'))
    const {result} = setup()

    await waitFor(() => expect(result.current.status).toBe('error'))
    if (result.current.status !== 'error') return
    const {retry} = result.current
    act(() => retry())

    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(fetchAgeAssuranceForAccount).toHaveBeenCalledTimes(2)
  })

  it('reports a failed read as loading while it is retried', async () => {
    let finishRetry!: () => void
    jest
      .mocked(fetchAgeAssuranceForAccount)
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishRetry = () =>
              resolve({
                state: {access: AgeAssuranceAccess.Full},
                flags: {adultContentDisabled: false},
              } as never)
          }),
      )
    const {result} = setup()
    await waitFor(() => expect(result.current.status).toBe('error'))
    if (result.current.status !== 'error') return
    const {retry} = result.current

    act(() => retry())

    await waitFor(() =>
      expect(fetchAgeAssuranceForAccount).toHaveBeenCalledTimes(2),
    )
    await waitFor(() => expect(result.current.status).toBe('loading'))
    act(() => finishRetry())
    await waitFor(() => expect(result.current.status).toBe('ready'))
  })

  it('reports a read whose failure is being refetched as loading', async () => {
    const {result} = setup({
      labelersFailed: {error: new Error('labelers offline'), isFetching: true},
    })

    await waitFor(() => expect(fetchAgeAssuranceForAccount).toHaveBeenCalled())
    expect(result.current.status).toBe('loading')
  })

  it('retries every read that failed', async () => {
    const ageAssuranceError = new Error('age assurance offline')
    jest
      .mocked(fetchAgeAssuranceForAccount)
      .mockRejectedValueOnce(ageAssuranceError)
    const refetchLabelers = jest.fn(() => Promise.resolve())
    const {result} = setup({
      labelersFailed: {
        error: new Error('labelers offline'),
        isFetching: false,
        refetch: refetchLabelers,
      },
    })
    // Both reads have failed once the age assurance error is the one shown.
    await waitFor(() => {
      expect(result.current.status).toBe('error')
      if (result.current.status === 'error') {
        expect(result.current.error).toBe(ageAssuranceError)
      }
    })
    if (result.current.status !== 'error') return
    const {retry} = result.current

    act(() => retry())

    expect(refetchLabelers).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(fetchAgeAssuranceForAccount).toHaveBeenCalledTimes(2),
    )
  })

  it('is not ready until its labelers’ definitions are', async () => {
    const {result} = setup({labelersLoaded: false})

    await waitFor(() => expect(fetchAgeAssuranceForAccount).toHaveBeenCalled())
    expect(result.current.status).toBe('loading')
  })
})
