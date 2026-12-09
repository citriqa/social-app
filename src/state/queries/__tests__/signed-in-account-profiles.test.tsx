import {type PropsWithChildren} from 'react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react-native'

import {
  publicProfilesQueryKey,
  RQKEY,
  useSignedInAccountProfiles,
} from '../profile'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'

const mockSessionCall = jest.fn()
const mockPublicCall = jest.fn()
jest.mock('#/state/session', () => ({
  useSession: () => ({
    currentAccount: {did: 'did:plc:alice'},
    accounts: [{did: 'did:plc:alice'}, {did: 'did:plc:bob'}],
  }),
  useAppviewClient: () => ({call: mockSessionCall}),
  usePublicAppviewClient: () => ({call: mockPublicCall}),
  usePdsClient: () => ({}),
  useGetAccountClients: () => () => Promise.reject(new Error('unused')),
}))
jest.mock('#/state/queries/unstable-profile-cache', () => ({
  useUnstableProfileViewCache: () => ({getUnstableProfile: () => undefined}),
}))
// What the module's mutations pull in needs native modules; the queries do not.
jest.mock('#/state/cache/profile-shadow', () => ({}))
jest.mock('#/state/queries/post-feed', () => ({}))
jest.mock('#/state/shell/progress-guide', () => ({}))
jest.mock('#/lib/api', () => ({}))
jest.mock('#/state/queries/messages/list-conversations', () => ({}))

function setup() {
  mockSessionCall
    .mockReset()
    .mockImplementation((_method, {actor}: {actor: string}) =>
      Promise.resolve({did: actor, handle: 'own'}),
    )
  mockPublicCall
    .mockReset()
    .mockImplementation((_method, {actors}: {actors: string[]}) =>
      Promise.resolve({
        profiles: actors.map(did => ({did, handle: 'public'})),
      }),
    )
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return {
    queryClient,
    ...renderHook(() => useSignedInAccountProfiles(), {wrapper}),
  }
}

describe('useSignedInAccountProfiles', () => {
  it('reads the current account’s profile through its session and the others’ publicly', async () => {
    const {result, queryClient} = setup()

    await waitFor(() => {
      expect(result.current.currentProfile?.handle).toBe('own')
      expect(result.current.getOtherProfile(BOB)?.handle).toBe('public')
    })
    expect(mockSessionCall).toHaveBeenCalledTimes(1)
    expect(mockSessionCall).toHaveBeenCalledWith(expect.anything(), {
      actor: ALICE,
    })
    expect(mockPublicCall).toHaveBeenCalledWith(expect.anything(), {
      actors: [BOB],
    })
    // The current account's profile is the one a profile edit refreshes.
    expect(queryClient.getQueryData(RQKEY(ALICE))).toBeDefined()
    expect(
      queryClient.getQueryData(publicProfilesQueryKey([BOB])),
    ).toBeDefined()
  })
})
