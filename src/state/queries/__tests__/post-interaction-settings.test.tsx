import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook, waitFor} from '@testing-library/react-native'

import {
  useFetchPostInteractionSettings,
  usePostInteractionSettingsMutation,
} from '#/state/queries/post-interaction-settings'
import {
  createAccountPreferencesQueryKey,
  preferencesQueryKey,
  usePreferencesQuery,
} from '#/state/queries/preferences'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

function storedPreferences(did: DidString) {
  return {
    moderationPrefs: {labelers: []},
    savedFeeds: [],
    feedViewPrefs: {},
    threadViewPrefs: {},
    postInteractionSettings: {threadgateAllowRules: [], owner: did},
  }
}

const mockPdsCall = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
const mockGetAccountClients = jest.fn((did: DidString) =>
  Promise.resolve({
    did,
    pdsClient: {did, call: mockPdsCall[did]},
    appviewClient: {},
    chatClient: {},
  }),
)
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  usePdsClient: () => ({did: ALICE, call: mockPdsCall[ALICE]}),
  useAppviewClient: () => ({}),
  useChatClient: () => ({}),
  useGetAccountClients: () => mockGetAccountClients,
}))
jest.mock('#/state/session/moderation', () => ({
  applyLabelersToClient: jest.fn(),
  saveLabelers: jest.fn(),
}))
jest.mock('#/ageAssurance', () => ({useAgeAssurance: () => ({})}))
jest.mock('#/ageAssurance/util', () => ({
  applyAgeAssuranceToModerationPrefs: (prefs: unknown) => prefs,
}))
jest.mock('#/analytics', () => ({useAnalytics: () => ({})}))

function setup() {
  for (const [did, call] of Object.entries(mockPdsCall)) {
    call
      .mockReset()
      .mockImplementation(() =>
        Promise.resolve(storedPreferences(did as DidString)),
      )
  }
  mockGetAccountClients.mockClear()
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return {queryClient, wrapper}
}

function cachedKeys(queryClient: QueryClient) {
  return queryClient
    .getQueryCache()
    .getAll()
    .map(query => query.queryKey)
}

describe('usePreferencesQuery as another account', () => {
  it('reads another account’s through its own session', async () => {
    const {queryClient, wrapper} = setup()
    const {result} = renderHook(() => usePreferencesQuery({accountDid: BOB}), {
      wrapper,
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockGetAccountClients).toHaveBeenCalledWith(BOB)
    expect(mockPdsCall[ALICE]).not.toHaveBeenCalled()
    expect(cachedKeys(queryClient)).toEqual([
      createAccountPreferencesQueryKey(BOB),
    ])
  })

  it('reads the current account, named, through its own query', async () => {
    const {queryClient, wrapper} = setup()
    const {result} = renderHook(
      () => usePreferencesQuery({accountDid: ALICE}),
      {wrapper},
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(mockGetAccountClients).not.toHaveBeenCalled()
    expect(cachedKeys(queryClient)).toEqual([preferencesQueryKey])
  })
})

describe('useFetchPostInteractionSettings', () => {
  it('fetches the current account’s through its preferences query', async () => {
    const {queryClient, wrapper} = setup()
    const {result} = renderHook(() => useFetchPostInteractionSettings(), {
      wrapper,
    })

    let settings: unknown
    await act(async () => {
      settings = await result.current(ALICE)
    })

    expect(settings).toEqual(storedPreferences(ALICE).postInteractionSettings)
    expect(mockGetAccountClients).not.toHaveBeenCalled()
    // The entry the current account's preference mutations invalidate.
    expect(cachedKeys(queryClient)).toEqual([preferencesQueryKey])
  })

  it('fetches another account’s through its own session', async () => {
    const {queryClient, wrapper} = setup()
    const {result} = renderHook(() => useFetchPostInteractionSettings(), {
      wrapper,
    })

    let settings: unknown
    await act(async () => {
      settings = await result.current(BOB)
    })

    expect(settings).toEqual(storedPreferences(BOB).postInteractionSettings)
    expect(mockPdsCall[ALICE]).not.toHaveBeenCalled()
    expect(cachedKeys(queryClient)).toEqual([
      createAccountPreferencesQueryKey(BOB),
    ])
  })

  it('uses cached settings when reading them fails', async () => {
    const {queryClient, wrapper} = setup()
    queryClient.setQueryData(preferencesQueryKey, storedPreferences(ALICE))
    await queryClient.invalidateQueries({queryKey: preferencesQueryKey})
    mockPdsCall[ALICE].mockRejectedValue(new Error('offline'))
    const {result} = renderHook(() => useFetchPostInteractionSettings(), {
      wrapper,
    })

    let settings: unknown
    await act(async () => {
      settings = await result.current(ALICE)
    })

    expect(mockPdsCall[ALICE]).toHaveBeenCalled()
    expect(settings).toEqual(storedPreferences(ALICE).postInteractionSettings)
  })
})

describe('usePostInteractionSettingsMutation', () => {
  function seed(queryClient: QueryClient) {
    queryClient.setQueryData(preferencesQueryKey, storedPreferences(ALICE))
    queryClient.setQueryData(
      createAccountPreferencesQueryKey(BOB),
      storedPreferences(BOB),
    )
    return (key: readonly unknown[]) =>
      queryClient.getQueryState(key)?.isInvalidated
  }

  it('invalidates only the preferences of another account it saves for', async () => {
    const {queryClient, wrapper} = setup()
    const isInvalidated = seed(queryClient)
    const {result} = renderHook(
      () => usePostInteractionSettingsMutation({accountDid: BOB}),
      {wrapper},
    )

    await act(async () => {
      await result.current.mutateAsync({})
    })

    expect(mockPdsCall[BOB]).toHaveBeenCalledTimes(1)
    expect(mockPdsCall[ALICE]).not.toHaveBeenCalled()
    expect(isInvalidated(createAccountPreferencesQueryKey(BOB))).toBe(true)
    expect(isInvalidated(preferencesQueryKey)).toBe(false)
  })

  it.each([
    ['named', ALICE],
    ['unnamed', undefined],
  ])(
    'saves the current account’s, %s, through its session',
    async (_, accountDid) => {
      const {queryClient, wrapper} = setup()
      const isInvalidated = seed(queryClient)
      const {result} = renderHook(
        () => usePostInteractionSettingsMutation({accountDid}),
        {wrapper},
      )

      await act(async () => {
        await result.current.mutateAsync({})
      })

      expect(mockGetAccountClients).not.toHaveBeenCalled()
      expect(mockPdsCall[ALICE]).toHaveBeenCalledTimes(1)
      expect(isInvalidated(preferencesQueryKey)).toBe(true)
      expect(isInvalidated(createAccountPreferencesQueryKey(BOB))).toBe(false)
    },
  )
})
