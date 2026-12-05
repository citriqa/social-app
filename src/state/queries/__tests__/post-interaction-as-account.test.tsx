import {type PropsWithChildren} from 'react'
import {type AtUriString} from '@atproto/syntax'
import {deleteLike, like} from '@bsky/sdk'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook} from '@testing-library/react-native'

import {type SessionAccount, useGetAccountClients} from '#/state/session'
import {type app} from '#/lexicons'
import {
  type PostAsAccountBlock,
  PostInteractionAsAccountBlockedError,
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
function setup() {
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
  const appviewCall = jest.fn(() =>
    Promise.reject(new Error('unexpected appview call')),
  )
  /** Bob's view of the post, as the appview has it now. */
  const read = () => {
    const [likeUri] = indexed
    return {
      ...POST,
      author: {did: 'did:plc:author', handle: 'author.test'},
      viewer: {like: likeUri},
    } as unknown as app.bsky.feed.defs.PostView
  }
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
  const toggleLike = ({
    addBlock,
    only,
  }: {addBlock?: PostAsAccountBlock; only?: 'add' | 'remove'} = {}) =>
    hook.result.current.mutateAsync({
      account,
      kind: 'like',
      post: POST,
      accountPost: read(),
      addBlock,
      only,
    })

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

  it('trusts the appview once it shows a change made elsewhere', async () => {
    const {toggleLike, repo, index} = setup()
    await act(async () => {
      await toggleLike()
    })
    index()
    await act(async () => {
      await toggleLike()
    })
    // Liked again elsewhere before this device's removal is a minute old.
    repo.add('at://did:plc:bob/app.bsky.feed.like/elsewhere')
    index()

    await act(async () => {
      await expect(toggleLike()).resolves.toMatchObject({active: false})
    })

    // The like the appview showed was removed; no second like was added.
    expect(repo.size).toBe(0)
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

  it('refuses to add a like for the reason given', async () => {
    const {toggleLike, pdsCall} = setup()

    await act(async () => {
      await expect(toggleLike({addBlock: 'blocked'})).rejects.toEqual(
        new PostInteractionAsAccountBlockedError('blocked'),
      )
    })

    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('removes a like even when it may not add one', async () => {
    const {toggleLike, repo, index} = setup()
    await act(async () => {
      await toggleLike()
    })
    index()

    await act(async () => {
      await expect(toggleLike({addBlock: 'blocked'})).resolves.toMatchObject({
        active: false,
        changed: true,
      })
    })

    expect(repo.size).toBe(0)
  })

  it('removes a like it just wrote even when it may not add one', async () => {
    const {toggleLike, repo} = setup()
    await act(async () => {
      await toggleLike()
    })

    // Not indexed yet: only this device knows of the like.
    await act(async () => {
      await expect(
        toggleLike({addBlock: 'hidden-by-moderation'}),
      ).resolves.toMatchObject({active: false})
    })

    expect(repo.size).toBe(0)
  })

  it('refuses a post read without the account’s viewer state, even to undo', async () => {
    const {pdsCall} = setup()
    const hook = renderHook(() => usePostInteractionAsAccountMutation(), {
      wrapper: ({children}: PropsWithChildren) => (
        <QueryClientProvider client={new QueryClient()}>
          {children}
        </QueryClientProvider>
      ),
    })

    await act(async () => {
      await expect(
        hook.result.current.mutateAsync({
          account: {
            did: 'did:plc:nobody',
            handle: 'n.test',
          } as unknown as SessionAccount,
          kind: 'like',
          post: POST,
          accountPost: {
            ...POST,
            author: {did: 'did:plc:author', handle: 'author.test'},
          } as unknown as app.bsky.feed.defs.PostView,
        }),
      ).rejects.toEqual(new PostInteractionAsAccountBlockedError('not-visible'))
    })

    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('leaves an existing like when only adding', async () => {
    const {toggleLike, repo, index, pdsCall} = setup()
    await act(async () => {
      await toggleLike()
    })
    index()

    await act(async () => {
      await expect(toggleLike({only: 'add'})).resolves.toMatchObject({
        active: true,
        changed: false,
      })
    })

    expect(repo.size).toBe(1)
    expect(pdsCall).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when only removing a like there is not', async () => {
    const {toggleLike, pdsCall} = setup()

    await act(async () => {
      await expect(toggleLike({only: 'remove'})).resolves.toMatchObject({
        active: false,
        changed: false,
      })
    })

    expect(pdsCall).not.toHaveBeenCalled()
  })
})
