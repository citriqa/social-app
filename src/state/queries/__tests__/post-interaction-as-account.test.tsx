import {type PropsWithChildren} from 'react'
import {type AtUriString} from '@atproto/syntax'
import {deleteLike, like} from '@bsky/sdk'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook} from '@testing-library/react-native'

import {type SessionAccount, useGetAccountClients} from '#/state/session'
import {app} from '#/lexicons'
import {
  PostNotVisibleToAccountError,
  usePostInteractionAsAccountMutation,
} from '../post'

jest.mock('#/state/session', () => ({
  useAppviewClient: jest.fn(),
  useGetAccountClients: jest.fn(),
  usePdsClient: jest.fn(),
  useSession: jest.fn(),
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

const POST = {
  uri: 'at://did:plc:author/app.bsky.feed.post/1' as AtUriString,
  cid: 'bafypost',
}
let accountCount = 0

/**
 * Bob's repo and the appview's view of it. Likes land in the repo at once and
 * reach the appview only when the test calls `index()`.
 */
function setup({blockedBy = false} = {}) {
  const account = {
    did: `did:plc:bob${++accountCount}`,
    handle: 'bob.test',
  } as SessionAccount
  const repo = new Set<AtUriString>()
  let indexed = new Set<AtUriString>()
  let nextRkey = 0
  let likeGate: Promise<void> | undefined

  const pdsCall = jest.fn(async (method: unknown, params: unknown) => {
    if (method === like) {
      if (likeGate) {
        const gate = likeGate
        likeGate = undefined
        await gate
      }
      const uri =
        `at://${account.did}/app.bsky.feed.like/${++nextRkey}` as AtUriString
      repo.add(uri)
      return {uri}
    }
    if (method === deleteLike) {
      repo.delete(params as AtUriString)
      return {}
    }
    throw new Error('unexpected PDS call')
  })
  const appviewCall = jest.fn((method: unknown) => {
    if (method === app.bsky.feed.getPosts) {
      const [likeUri] = indexed
      return Promise.resolve({
        posts: [
          {
            ...POST,
            author: {viewer: {blockedBy}},
            viewer: {like: likeUri},
          },
        ],
      })
    }
    return Promise.reject(new Error('unexpected appview call'))
  })
  jest.mocked(useGetAccountClients).mockReturnValue(did =>
    Promise.resolve({
      did,
      appviewClient: {call: appviewCall} as never,
      pdsClient: {call: pdsCall} as never,
      chatClient: {} as never,
    }),
  )

  const queryClient = new QueryClient({
    defaultOptions: {mutations: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const hook = renderHook(() => usePostInteractionAsAccountMutation(), {
    wrapper,
  })
  const toggleLike = () =>
    hook.result.current.mutateAsync({account, kind: 'like', post: POST})

  return {
    toggleLike,
    pdsCall,
    repo,
    index: () => {
      indexed = new Set(repo)
    },
    /** Holds the next like request until the returned function is called. */
    holdNextLike: () => {
      let release!: () => void
      likeGate = new Promise(resolve => (release = resolve))
      return () => release()
    },
  }
}

describe('usePostInteractionAsAccountMutation', () => {
  it('likes a post the account has not liked', async () => {
    const {toggleLike, repo} = setup()

    await act(async () => {
      await expect(toggleLike()).resolves.toMatchObject({active: true})
    })

    expect(repo.size).toBe(1)
  })

  it('removes a like the appview knows of', async () => {
    const {toggleLike, repo, index} = setup()
    await act(async () => {
      await toggleLike()
    })
    index()

    await act(async () => {
      await expect(toggleLike()).resolves.toMatchObject({active: false})
    })

    expect(repo.size).toBe(0)
  })

  it('removes a like it just wrote, before the appview has it', async () => {
    const {toggleLike, repo, pdsCall} = setup()
    await act(async () => {
      await toggleLike()
    })

    // The appview has not indexed the like yet.
    await act(async () => {
      await expect(toggleLike()).resolves.toMatchObject({active: false})
    })

    expect(repo.size).toBe(0)
    expect(pdsCall).toHaveBeenCalledTimes(2)
  })

  it('runs a second toggle after the first, not alongside it', async () => {
    const {toggleLike, repo, holdNextLike} = setup()
    const releaseLike = holdNextLike()

    await act(async () => {
      const both = Promise.all([toggleLike(), toggleLike()])
      // Let the first toggle reach the held like request.
      await new Promise(resolve => setTimeout(resolve, 0))
      releaseLike()
      await both
    })

    // Liked, then unliked: no second like record.
    expect(repo.size).toBe(0)
  })

  it('refuses a post whose author blocks the account', async () => {
    const {toggleLike, pdsCall} = setup({blockedBy: true})

    await act(async () => {
      await expect(toggleLike()).rejects.toBeInstanceOf(
        PostNotVisibleToAccountError,
      )
    })

    expect(pdsCall).not.toHaveBeenCalled()
  })
})
