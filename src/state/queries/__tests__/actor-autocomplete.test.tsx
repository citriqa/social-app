import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook, waitFor} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {
  RQKEY,
  useActorAutocompleteFn,
  useActorAutocompleteQuery,
} from '../actor-autocomplete'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

let mockOverride: ModerationOptsLoadable | undefined

const mockSearch = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({call: mockSearch[ALICE]}),
  useGetAccountClients: () => (did: DidString) =>
    Promise.resolve({appviewClient: {call: mockSearch[did]}}),
}))
jest.mock('../../preferences/moderation-opts', () => ({
  useModerationOpts: () => undefined,
  useModerationOptsOverride: () => mockOverride,
}))
// The constants only, not the app shell the preferences queries pull in.
jest.mock('../preferences', () => jest.requireActual('../preferences/const'))

const CAROL = {did: 'did:plc:carol', handle: 'carol.test'}

const READY_OVERRIDE: ModerationOptsLoadable = {
  status: 'ready',
  value: {
    userDid: BOB,
    prefs: {
      adultContentEnabled: false,
      labels: {},
      labelers: [],
      mutedWords: [],
      hiddenPosts: [],
    },
  },
}
const NOT_READY_OVERRIDES: [string, ModerationOptsLoadable][] = [
  ['are loading', {status: 'loading'}],
  [
    'failed to load',
    {status: 'error', error: new Error('offline'), retry: () => {}},
  ],
]

function makeWrapper(
  queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  }),
) {
  mockOverride = undefined
  for (const search of Object.values(mockSearch)) {
    search.mockReset().mockResolvedValue({actors: []})
  }
  return ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

function setup() {
  const wrapper = makeWrapper()
  return renderHook(
    ({accountDid}: {accountDid?: DidString}) =>
      useActorAutocompleteFn({accountDid}),
    {wrapper, initialProps: {}},
  )
}

describe('useActorAutocompleteFn', () => {
  it('keeps its identity, but searches as the latest account', async () => {
    const {result, rerender} = setup()
    const autocomplete = result.current

    await act(() => autocomplete({query: 'carol'}))
    expect(mockSearch[ALICE]).toHaveBeenCalledTimes(1)

    rerender({accountDid: BOB})
    expect(result.current).toBe(autocomplete)

    await act(() => autocomplete({query: 'carol'}))
    expect(mockSearch[BOB]).toHaveBeenCalledTimes(1)
    // Cached per reader: Bob's search did not reuse Alice's results.
    expect(mockSearch[ALICE]).toHaveBeenCalledTimes(1)
  })

  it('never returns results read as an account no longer the reader', async () => {
    const {result, rerender} = setup()
    const autocomplete = result.current
    const DAVE = {did: 'did:plc:dave', handle: 'dave.test'}
    let resolveAlice!: (value: unknown) => void
    mockSearch[ALICE].mockReturnValue(
      new Promise(resolve => {
        resolveAlice = resolve
      }),
    )
    mockSearch[BOB].mockResolvedValue({actors: [DAVE]})

    const pending = autocomplete({query: 'd'})
    rerender({accountDid: BOB})
    resolveAlice({actors: [CAROL]})

    const suggestions = await act(() => pending)
    expect(suggestions.map(actor => actor.handle)).toEqual(['dave.test'])
    expect(mockSearch[BOB]).toHaveBeenCalledTimes(1)
  })

  it('suggests nobody until overriding moderation settings are ready', async () => {
    const {result, rerender} = setup()
    mockSearch[BOB].mockResolvedValue({actors: [CAROL]})

    mockOverride = {status: 'loading'}
    rerender({accountDid: BOB})
    await expect(result.current({query: 'carol'})).resolves.toEqual([])
    expect(mockSearch[BOB]).not.toHaveBeenCalled()

    mockOverride = READY_OVERRIDE
    rerender({accountDid: BOB})
    const suggestions = await result.current({query: 'carol'})
    expect(suggestions.map(actor => actor.handle)).toEqual(['carol.test'])
  })

  it('suggests nobody under overriding moderation settings that failed', async () => {
    const {result, rerender} = setup()
    mockSearch[BOB].mockResolvedValue({actors: [CAROL]})

    mockOverride = {
      status: 'error',
      error: new Error('offline'),
      retry: () => {},
    }
    rerender({accountDid: BOB})

    await expect(result.current({query: 'carol'})).resolves.toEqual([])
  })
})

describe('useActorAutocompleteQuery', () => {
  function setupQuery(override: ModerationOptsLoadable | undefined) {
    const wrapper = makeWrapper()
    mockOverride = override
    mockSearch[BOB].mockResolvedValue({actors: [CAROL]})
    return renderHook(
      () => useActorAutocompleteQuery('carol', false, 8, {accountDid: BOB}),
      {wrapper},
    )
  }

  it.each(NOT_READY_OVERRIDES)(
    'suggests nobody while overriding moderation settings %s',
    async (_, override) => {
      const {result} = setupQuery(override)

      await waitFor(() => expect(result.current.isSuccess).toBe(true))
      expect(result.current.data).toEqual([])
    },
  )

  it('suggests accounts once overriding moderation settings are ready', async () => {
    const {result} = setupQuery(READY_OVERRIDE)

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.map(actor => actor.handle)).toEqual([
      'carol.test',
    ])
  })
})

describe('useActorAutocompleteQuery as an account', () => {
  function keysAfterSearching(accountDid: DidString | undefined) {
    const queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}},
    })
    const wrapper = makeWrapper(queryClient)
    const {result} = renderHook(
      () => useActorAutocompleteQuery('carol', false, 8, {accountDid}),
      {wrapper},
    )
    return {
      result,
      keys: () =>
        queryClient
          .getQueryCache()
          .getAll()
          .map(query => query.queryKey),
    }
  }

  it.each([
    ['unnamed', undefined],
    ['named', ALICE],
  ])(
    'searches as the current account, %s, as without an account',
    async (_, accountDid) => {
      const {result, keys} = keysAfterSearching(accountDid)
      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(keys()).toEqual([RQKEY('carol')])
      expect(mockSearch[ALICE]).toHaveBeenCalledTimes(1)
    },
  )

  it('searches as another account through its own session', async () => {
    const {result, keys} = keysAfterSearching(BOB)
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(keys()).toEqual([
      ['account-actor-autocomplete', {prefix: 'carol', viewer: BOB}, {}],
    ])
    expect(mockSearch[ALICE]).not.toHaveBeenCalled()
  })
})

describe('useActorAutocompleteQuery while loading', () => {
  function setupMaintained() {
    const wrapper = makeWrapper()
    mockSearch[ALICE].mockResolvedValue({actors: [CAROL]})
    return renderHook(
      ({prefix, accountDid}: {prefix: string; accountDid?: DidString}) =>
        useActorAutocompleteQuery(prefix, true, 8, {accountDid}),
      {wrapper, initialProps: {prefix: 'carol'}},
    )
  }

  it('keeps the previous results for the same reader', async () => {
    const {result, rerender} = setupMaintained()
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    mockSearch[ALICE].mockReturnValue(new Promise(() => {}))
    rerender({prefix: 'caro'})
    expect(result.current.isPlaceholderData).toBe(true)
    expect(result.current.data?.map(actor => actor.handle)).toEqual([
      'carol.test',
    ])
  })

  it('drops the previous results when the reader changes', async () => {
    const {result, rerender} = setupMaintained()
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    mockSearch[BOB].mockReturnValue(new Promise(() => {}))
    rerender({prefix: 'carol', accountDid: BOB})
    expect(result.current.isPlaceholderData).toBe(false)
    expect(result.current.data).toBeUndefined()
  })
})
