import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react-native'

import {RQKEY, useProfileQuery} from '../profile'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

const mockGetProfile = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({call: mockGetProfile[ALICE]}),
  usePdsClient: () => ({}),
  useGetAccountClients: () => (did: DidString) =>
    Promise.resolve({appviewClient: {call: mockGetProfile[did]}}),
}))
jest.mock('#/state/queries/unstable-profile-cache', () => ({
  useUnstableProfileViewCache: () => ({getUnstableProfile: () => undefined}),
}))
// What the module's mutations pull in needs native modules; the query does not.
jest.mock('#/state/cache/profile-shadow', () => ({}))
jest.mock('#/state/queries/post-feed', () => ({}))
jest.mock('#/state/shell/progress-guide', () => ({}))
jest.mock('#/lib/api', () => ({}))
jest.mock('#/state/queries/messages/list-conversations', () => ({}))

function setup(
  initialProps: {did?: DidString; accountDid?: DidString} = {
    did: BOB,
    accountDid: BOB,
  },
  queryClient = createQueryClient(),
) {
  for (const [reader, getProfile] of Object.entries(mockGetProfile)) {
    getProfile
      .mockReset()
      .mockImplementation((_method, {actor}: {actor: string}) =>
        Promise.resolve({did: actor, handle: `read-by-${reader}`}),
      )
  }
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return renderHook(
    ({did, accountDid}: {did?: DidString; accountDid?: DidString}) =>
      useProfileQuery({did, accountDid}),
    {wrapper, initialProps},
  )
}

function createQueryClient() {
  return new QueryClient({defaultOptions: {queries: {retry: false}}})
}

describe('useProfileQuery as an account', () => {
  it('reads as the named account, not the current one', async () => {
    const {result} = setup()

    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.data?.handle).toBe(`read-by-${BOB}`)
    expect(mockGetProfile[BOB]).toHaveBeenCalledWith(expect.anything(), {
      actor: BOB,
    })
    expect(mockGetProfile[ALICE]).not.toHaveBeenCalled()
  })

  it('caches per reader', async () => {
    const {result, rerender} = setup()
    await waitFor(() => expect(result.current.data).toBeDefined())

    rerender({did: BOB, accountDid: ALICE})

    await waitFor(() =>
      expect(result.current.data?.handle).toBe(`read-by-${ALICE}`),
    )
    expect(mockGetProfile[BOB]).toHaveBeenCalledTimes(1)
    expect(mockGetProfile[ALICE]).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['named', ALICE],
    ['unnamed', undefined],
  ])(
    'reads as the current account, %s, through its own profile query',
    (_, accountDid) => {
      const queryClient = createQueryClient()
      queryClient.setQueryData(RQKEY(BOB), {did: BOB, handle: 'cached'})
      const {result} = setup({did: BOB, accountDid}, queryClient)

      expect(result.current.data?.handle).toBe('cached')
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .map(query => query.queryKey),
      ).toEqual([RQKEY(BOB)])
    },
  )

  it('does not show the current account’s cached view as another account', () => {
    const queryClient = createQueryClient()
    queryClient.setQueryData(RQKEY(BOB), {did: BOB, handle: 'cached'})
    const {result} = setup({did: BOB, accountDid: BOB}, queryClient)

    // Before any read as Bob completes, nothing stands in for his view.
    expect(result.current.data).toBeUndefined()
  })

  it('reads nothing without a profile to read', () => {
    const {result} = setup({did: undefined, accountDid: BOB})

    expect(result.current.fetchStatus).toBe('idle')
  })
})
