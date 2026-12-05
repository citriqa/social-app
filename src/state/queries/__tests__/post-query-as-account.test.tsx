import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react-native'

import {PostNotFoundError, RQKEY, usePostQuery} from '../post'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString
const URI = 'at://did:plc:author/app.bsky.feed.post/1'

const mockGetPosts = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({call: mockGetPosts[ALICE]}),
  usePdsClient: () => ({}),
  useGetAccountClients: () => (did: DidString) =>
    Promise.resolve({appviewClient: {call: mockGetPosts[did]}}),
}))
jest.mock('#/analytics', () => ({useAnalytics: jest.fn()}))
jest.mock('#/analytics/metrics', () => ({toClout: jest.fn()}))
jest.mock('#/state/userActionHistory', () => ({}))
jest.mock('#/state/cache/post-shadow', () => ({updatePostShadow: jest.fn()}))
jest.mock('../profile', () => ({findProfileQueryData: jest.fn()}))
jest.mock('../../cache/thread-mutes', () => ({
  useIsThreadMuted: jest.fn(),
  useSetThreadMute: jest.fn(),
}))

function setup(accountDid: DidString | undefined, {visible = true} = {}) {
  for (const [reader, getPosts] of Object.entries(mockGetPosts)) {
    getPosts
      .mockReset()
      .mockResolvedValue({posts: visible ? [{uri: URI, readBy: reader}] : []})
  }
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const {result} = renderHook(() => usePostQuery(URI, {accountDid}), {
    wrapper,
  })
  const keys = () =>
    queryClient
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey)
  return {result, keys}
}

describe('usePostQuery as an account', () => {
  it.each([
    ['unnamed', undefined],
    ['named', ALICE],
  ])(
    'reads as the current account, %s, as without an account',
    async (_, accountDid) => {
      const {result, keys} = setup(accountDid)
      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(result.current.data).toMatchObject({readBy: ALICE})
      expect(keys()).toEqual([RQKEY(URI)])
    },
  )

  it('reads as another account through its own session', async () => {
    const {result, keys} = setup(BOB)
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(result.current.data).toMatchObject({readBy: BOB})
    expect(keys()).toEqual([['accountPost', {uri: URI, viewer: BOB}, {}]])
    expect(mockGetPosts[ALICE]).not.toHaveBeenCalled()
  })

  it('tells a post the account cannot see from a failed read', async () => {
    const {result} = setup(BOB, {visible: false})
    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(result.current.error).toBeInstanceOf(PostNotFoundError)
  })
})
