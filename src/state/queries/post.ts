import {useCallback} from 'react'
import {type Client} from '@atproto/lex'
import {
  AtUri,
  type AtUriString,
  type DidString,
  type HandleString,
} from '@atproto/syntax'
import {deleteLike, deletePost, deleteRepost, like, repost} from '@bsky/sdk'
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from '@tanstack/react-query'

import {useToggleMutationQueue} from '#/lib/hooks/useToggleMutationQueue'
import {updatePostShadow} from '#/state/cache/post-shadow'
import {type Shadow} from '#/state/cache/types'
import {
  type SessionAccount,
  useAppviewClient,
  useGetAccountClients,
  usePdsClient,
  useSession,
} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import * as userActionHistory from '#/state/userActionHistory'
import {useAnalytics} from '#/analytics'
import {type Metrics, toClout} from '#/analytics/metrics'
import {app, com} from '#/lexicons'
import {useIsThreadMuted, useSetThreadMute} from '../cache/thread-mutes'
import {findProfileQueryData} from './profile'
import {type GetAccountClients} from './read-as-account'
import {createViewerQueryKey} from './util'
import {
  interactionKey,
  type InteractionState,
  readInteractionAsAccount,
  recordWrittenInteraction,
} from './written-interactions'

const RQKEY_ROOT = 'post'
export const RQKEY = (postUri: string) => [RQKEY_ROOT, postUri]

/** Thrown when the account read as cannot see a post, or it does not exist. */
export class PostNotFoundError extends Error {
  name = 'PostNotFoundError'
  constructor() {
    super('No data')
  }
}

/** A post as a signed-in account sees it. */
export function usePostQuery(
  uri: string | undefined,
  {
    accountDid,
  }: {
    /**
     * The account to read as; the current one when undefined. See
     * `getOtherAccountDid`.
     */
    accountDid?: DidString
  } = {},
) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const client = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  const options: UseQueryOptions<
    app.bsky.feed.defs.PostView,
    Error,
    app.bsky.feed.defs.PostView,
    QueryKey
  > = otherAccountDid
    ? accountPostQueryOptions({
        uri,
        accountDid: otherAccountDid,
        getAccountClients,
      })
    : {
        queryKey: RQKEY(uri || ''),
        queryFn: async () => {
          if (!uri) throw new Error('[unreachable] No URI provided')

          const post = await fetchPost(client, uri)
          if (post) {
            return post
          }

          throw new PostNotFoundError()
        },
        enabled: !!uri,
      }
  return useQuery(options)
}

const accountPostQueryKeyRoot = 'accountPost'

/**
 * Query options for a post as a signed-in account other than the current one
 * sees it, read through its own session (see `getOtherAccountDid`): its
 * labels, and the account's own viewer state towards the post and its author.
 */
function accountPostQueryOptions({
  uri,
  accountDid,
  getAccountClients,
}: {
  uri: string | undefined
  accountDid: DidString
  getAccountClients: GetAccountClients
}) {
  return queryOptions<
    app.bsky.feed.defs.PostView,
    Error,
    app.bsky.feed.defs.PostView,
    QueryKey
  >({
    queryKey: createViewerQueryKey(accountPostQueryKeyRoot, {
      uri: uri ?? '',
      viewer: accountDid,
    }),
    queryFn: uri
      ? async () => {
          const {appviewClient} = await getAccountClients(accountDid)
          const post = await fetchPost(appviewClient, uri)
          if (post) {
            return post
          }
          throw new PostNotFoundError()
        }
      : skipToken,
  })
}

/**
 * The post as a signed-in account other than the current one sees it, read
 * afresh rather than from the cache, for deciding what the account may do with
 * it: a block or setting may have changed since it was cached. Rejects with
 * {@link PostNotFoundError} when the account cannot see the post.
 */
export function fetchAccountPost({
  queryClient,
  getAccountClients,
  uri,
  accountDid,
}: {
  queryClient: QueryClient
  getAccountClients: GetAccountClients
  uri: string
  accountDid: DidString
}): Promise<app.bsky.feed.defs.PostView> {
  return queryClient.fetchQuery({
    ...accountPostQueryOptions({uri, accountDid, getAccountClients}),
    staleTime: 0,
  })
}

/**
 * Read one post by AT-URI, resolving a handle authority first when the URI
 * carries one.
 *
 * The appview response is asserted to the generated view at this single
 * boundary rather than at every consumer.
 */
async function fetchPost(
  client: Client,
  uri: string,
): Promise<app.bsky.feed.defs.PostView | undefined> {
  const urip = new AtUri(uri)

  if (!urip.host.startsWith('did:')) {
    const data = await client.call(com.atproto.identity.resolveHandle, {
      handle: urip.host as HandleString,
    })
    urip.host = data.did
  }

  const data = await client.call(app.bsky.feed.getPosts, {
    uris: [urip.toString()],
  })
  return data.posts[0]
}

export function precachePost(
  queryClient: QueryClient,
  uri: string,
  post: app.bsky.feed.defs.PostView,
) {
  queryClient.setQueryData(RQKEY(uri), post)
}

export function useGetPost() {
  const queryClient = useQueryClient()
  const client = useAppviewClient()
  return useCallback(
    async ({uri}: {uri: string}) => {
      return queryClient.fetchQuery({
        queryKey: RQKEY(uri || ''),
        async queryFn() {
          const post = await fetchPost(client, uri)
          if (post) {
            return post
          }

          throw new Error('useGetPost: post not found')
        },
      })
    },
    [queryClient, client],
  )
}

export function useGetPosts() {
  const queryClient = useQueryClient()
  const client = useAppviewClient()
  return useCallback(
    async ({uris}: {uris: string[]}) => {
      return queryClient.fetchQuery({
        queryKey: RQKEY(uris.join(',') || ''),
        async queryFn() {
          const data = await client.call(app.bsky.feed.getPosts, {
            uris: uris as AtUriString[],
          })
          // See the note on `fetchPost` about the view shapes.
          return data.posts
        },
      })
    },
    [queryClient, client],
  )
}

export function usePostLikeMutationQueue(
  post: Shadow<app.bsky.feed.defs.PostView>,
  viaRepost: {uri: string; cid: string} | undefined,
  feedDescriptor: string | undefined,
  logContext: Metrics['post:like']['logContext'],
) {
  const queryClient = useQueryClient()
  const postUri = post.uri
  const postCid = post.cid
  const initialLikeUri = post.viewer?.like
  const likeMutation = usePostLikeMutation(feedDescriptor, logContext, post)
  const unlikeMutation = usePostUnlikeMutation(feedDescriptor, logContext, post)

  const queueToggle = useToggleMutationQueue({
    initialState: initialLikeUri,
    runMutation: async (prevLikeUri, shouldLike) => {
      if (shouldLike) {
        const {uri: likeUri} = await likeMutation.mutateAsync({
          uri: postUri,
          cid: postCid,
          via: viaRepost,
        })
        userActionHistory.like([postUri])
        return likeUri
      } else {
        if (prevLikeUri) {
          await unlikeMutation.mutateAsync({
            postUri: postUri,
            likeUri: prevLikeUri,
          })
          userActionHistory.unlike([postUri])
        }
        return undefined
      }
    },
    onSuccess(finalLikeUri) {
      // finalize
      updatePostShadow(queryClient, postUri, {
        likeUri: finalLikeUri,
      })
    },
  })

  const queueLike = useCallback(() => {
    // optimistically update
    updatePostShadow(queryClient, postUri, {
      likeUri: 'pending',
    })
    return queueToggle(true)
  }, [queryClient, postUri, queueToggle])

  const queueUnlike = useCallback(() => {
    // optimistically update
    updatePostShadow(queryClient, postUri, {
      likeUri: undefined,
    })
    return queueToggle(false)
  }, [queryClient, postUri, queueToggle])

  return [queueLike, queueUnlike] as const
}

function usePostLikeMutation(
  feedDescriptor: string | undefined,
  logContext: Metrics['post:like']['logContext'],
  post: Shadow<app.bsky.feed.defs.PostView>,
) {
  const {currentAccount} = useSession()
  const queryClient = useQueryClient()
  const postAuthor = post.author
  const pdsClient = usePdsClient()
  const ax = useAnalytics()
  return useMutation<
    {uri: AtUriString}, // responds with the uri of the like
    Error,
    {uri: string; cid: string; via?: {uri: string; cid: string}} // the post's uri and cid, and the repost uri/cid if present
  >({
    mutationFn: ({uri, cid, via}) => {
      let ownProfile: app.bsky.actor.defs.ProfileViewDetailed | undefined
      if (currentAccount) {
        ownProfile = findProfileQueryData(queryClient, currentAccount.did)
      }
      ax.metric('post:like', {
        uri,
        authorDid: postAuthor.did,
        logContext,
        doesPosterFollowLiker: postAuthor.viewer
          ? Boolean(postAuthor.viewer.followedBy)
          : undefined,
        doesLikerFollowPoster: postAuthor.viewer
          ? Boolean(postAuthor.viewer.following)
          : undefined,
        likerClout: toClout(ownProfile?.followersCount),
        postClout:
          post.likeCount != null &&
          post.repostCount != null &&
          post.replyCount != null
            ? toClout(post.likeCount + post.repostCount + post.replyCount)
            : undefined,
        feedDescriptor: feedDescriptor,
      })
      return pdsClient.call(like, {
        uri: uri as AtUriString,
        cid: cid,
        via: via ? {uri: via.uri as AtUriString, cid: via.cid} : undefined,
      })
    },
  })
}

function usePostUnlikeMutation(
  feedDescriptor: string | undefined,
  logContext: Metrics['post:unlike']['logContext'],
  post: Shadow<app.bsky.feed.defs.PostView>,
) {
  const pdsClient = usePdsClient()
  const ax = useAnalytics()
  return useMutation<void, Error, {postUri: string; likeUri: string}>({
    mutationFn: ({postUri, likeUri}) => {
      ax.metric('post:unlike', {
        uri: postUri,
        authorDid: post.author.did,
        logContext,
        feedDescriptor,
      })
      return pdsClient.call(deleteLike, likeUri as AtUriString)
    },
  })
}

export function usePostRepostMutationQueue(
  post: Shadow<app.bsky.feed.defs.PostView>,
  viaRepost: {uri: string; cid: string} | undefined,
  feedDescriptor: string | undefined,
  logContext: Metrics['post:repost']['logContext'],
) {
  const queryClient = useQueryClient()
  const postUri = post.uri
  const postCid = post.cid
  const initialRepostUri = post.viewer?.repost
  const repostMutation = usePostRepostMutation(feedDescriptor, logContext, post)
  const unrepostMutation = usePostUnrepostMutation(
    feedDescriptor,
    logContext,
    post,
  )

  const queueToggle = useToggleMutationQueue({
    initialState: initialRepostUri,
    runMutation: async (prevRepostUri, shouldRepost) => {
      if (shouldRepost) {
        const {uri: repostUri} = await repostMutation.mutateAsync({
          uri: postUri,
          cid: postCid,
          via: viaRepost,
        })
        return repostUri
      } else {
        if (prevRepostUri) {
          await unrepostMutation.mutateAsync({
            postUri: postUri,
            repostUri: prevRepostUri,
          })
        }
        return undefined
      }
    },
    onSuccess(finalRepostUri) {
      // finalize
      updatePostShadow(queryClient, postUri, {
        repostUri: finalRepostUri,
      })
    },
  })

  const queueRepost = useCallback(() => {
    // optimistically update
    updatePostShadow(queryClient, postUri, {
      repostUri: 'pending',
    })
    return queueToggle(true)
  }, [queryClient, postUri, queueToggle])

  const queueUnrepost = useCallback(() => {
    // optimistically update
    updatePostShadow(queryClient, postUri, {
      repostUri: undefined,
    })
    return queueToggle(false)
  }, [queryClient, postUri, queueToggle])

  return [queueRepost, queueUnrepost] as const
}

function usePostRepostMutation(
  feedDescriptor: string | undefined,
  logContext: Metrics['post:repost']['logContext'],
  post: Shadow<app.bsky.feed.defs.PostView>,
) {
  const pdsClient = usePdsClient()
  const ax = useAnalytics()
  return useMutation<
    {uri: AtUriString}, // responds with the uri of the repost
    Error,
    {uri: string; cid: string; via?: {uri: string; cid: string}} // the post's uri and cid, and the repost uri/cid if present
  >({
    mutationFn: ({uri, cid, via}) => {
      ax.metric('post:repost', {
        uri,
        authorDid: post.author.did,
        logContext,
        feedDescriptor,
      })
      return pdsClient.call(repost, {
        uri: uri as AtUriString,
        cid: cid,
        via: via ? {uri: via.uri as AtUriString, cid: via.cid} : undefined,
      })
    },
  })
}

function usePostUnrepostMutation(
  feedDescriptor: string | undefined,
  logContext: Metrics['post:unrepost']['logContext'],
  post: Shadow<app.bsky.feed.defs.PostView>,
) {
  const pdsClient = usePdsClient()
  const ax = useAnalytics()
  return useMutation<void, Error, {postUri: string; repostUri: string}>({
    mutationFn: ({postUri, repostUri}) => {
      ax.metric('post:unrepost', {
        uri: postUri,
        authorDid: post.author.did,
        logContext,
        feedDescriptor,
      })
      return pdsClient.call(deleteRepost, repostUri as AtUriString)
    },
  })
}

/** The interactions that can be toggled as another signed-in account. */
export type PostInteractionAsAccountKind = 'like' | 'repost' | 'bookmark'

/**
 * Why an account other than the current one may not interact with a post, as
 * it sees the post:
 *
 * - `not-visible`: it cannot see the post.
 * - `blocked`: a block stands between it and the author, which keeps the
 *   current account from liking, reposting or quoting too.
 * - `hidden-by-moderation`: its own moderation hides the post with no way to
 *   reveal it.
 */
export type PostAsAccountBlock =
  'not-visible' | 'blocked' | 'hidden-by-moderation'

/**
 * Thrown when an account may not toggle an interaction on a post, for the
 * reason {@link PostAsAccountBlock} gives.
 */
export class PostInteractionAsAccountBlockedError extends Error {
  constructor(readonly block: PostAsAccountBlock) {
    super(`The account cannot interact with this post: ${block}`)
    this.name = 'PostInteractionAsAccountBlockedError'
  }
}

/** Toggles of one interaction run one at a time, each seeing the last's write. */
const interactionQueues = new Map<string, Promise<unknown>>()

function enqueueInteraction<T>(key: string, task: () => Promise<T>) {
  const previous = interactionQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(task)
  interactionQueues.set(key, next)
  void next
    .catch(() => {})
    .finally(() => {
      if (interactionQueues.get(key) === next) {
        interactionQueues.delete(key)
      }
    })
  return next
}

/**
 * Toggle a like, repost or bookmark on a post as another signed-in account,
 * without switching to it. Mirrors the current account's like, repost and
 * bookmark mutations, with two differences:
 *
 * - The current account's viewer state says nothing about the other
 *   account's, so that account's own view of the post decides whether this
 *   adds or removes the interaction. The current account's caches are left
 *   untouched: its own viewer state does not change, and counts catch up on
 *   the next fetch.
 * - No `via` is recorded. It credits the repost the current account saw the
 *   post through, which the acting account did not.
 *
 * Toggles of one interaction run one at a time, each seeing the last one's
 * write; `useToggleMutationQueue`, which the current account's toggles use,
 * queues per component and is told which way to toggle, while here the way is
 * only known once the account's view is read, and the same post may be
 * toggled from more than one component.
 */
export function usePostInteractionAsAccountMutation() {
  const getAccountClients = useGetAccountClients()
  return useMutation<
    InteractionState & {
      /**
       * False when `only` found the account already as it would leave it, so
       * nothing was written.
       */
      changed: boolean
    },
    Error,
    {
      account: SessionAccount
      kind: PostInteractionAsAccountKind
      post: Pick<app.bsky.feed.defs.PostView, 'uri' | 'cid'>
      /**
       * The post as the account sees it, read for this action (see
       * `fetchAccountPost`).
       */
      accountPost: app.bsky.feed.defs.PostView
      /**
       * Why the account may not add the interaction, if it may not. It may
       * still undo one it has: removing an interaction is never refused.
       */
      addBlock?: PostAsAccountBlock
      /**
       * Only add, or only remove, the interaction, leaving it be if the
       * account already has it, or doesn't, rather than toggling it.
       */
      only?: 'add' | 'remove'
    }
  >({
    mutationFn: ({account, kind, post, accountPost, addBlock, only}) => {
      const key = interactionKey(account.did, kind, post.uri)
      return enqueueInteraction(key, async () => {
        const viewer = accountPost.viewer
        if (!viewer) {
          throw new PostInteractionAsAccountBlockedError('not-visible')
        }
        const {appviewClient, pdsClient} = await getAccountClients(account.did)
        const subject = {uri: post.uri, cid: post.cid}

        const current = readInteractionAsAccount({
          accountDid: account.did,
          kind,
          postUri: post.uri,
          viewer,
        })
        if (
          (only === 'add' && current.active) ||
          (only === 'remove' && !current.active)
        ) {
          return {...current, changed: false}
        }
        if (!current.active && addBlock) {
          throw new PostInteractionAsAccountBlockedError(addBlock)
        }

        let next: InteractionState
        switch (kind) {
          case 'like':
            if (current.active && current.record) {
              await pdsClient.call(deleteLike, current.record)
              next = {active: false}
            } else {
              const {uri} = await pdsClient.call(like, subject)
              next = {active: true, record: uri}
            }
            break
          case 'repost':
            if (current.active && current.record) {
              await pdsClient.call(deleteRepost, current.record)
              next = {active: false}
            } else {
              const {uri} = await pdsClient.call(repost, subject)
              next = {active: true, record: uri}
            }
            break
          case 'bookmark':
            if (current.active) {
              await appviewClient.call(app.bsky.bookmark.deleteBookmark, {
                uri: post.uri,
              })
              next = {active: false}
            } else {
              await appviewClient.call(
                app.bsky.bookmark.createBookmark,
                subject,
              )
              next = {active: true}
            }
            break
          default:
            kind satisfies never
            throw new Error(`Unknown interaction: ${String(kind)}`)
        }
        recordWrittenInteraction({
          accountDid: account.did,
          kind,
          postUri: post.uri,
          viewer,
          state: next,
        })
        return {...next, changed: true}
      })
    },
  })
}

export function usePostDeleteMutation() {
  const queryClient = useQueryClient()
  const pdsClient = usePdsClient()
  return useMutation<void, Error, {uri: string}>({
    mutationFn: async ({uri}) => {
      await pdsClient.call(deletePost, uri as AtUriString)
    },
    onSuccess(_, variables) {
      updatePostShadow(queryClient, variables.uri, {isDeleted: true})
    },
  })
}

export function useThreadMuteMutationQueue(
  post: Shadow<app.bsky.feed.defs.PostView>,
  rootUri: string,
) {
  const threadMuteMutation = useThreadMuteMutation()
  const threadUnmuteMutation = useThreadUnmuteMutation()
  const isThreadMuted = useIsThreadMuted(rootUri, post.viewer?.threadMuted)
  const setThreadMute = useSetThreadMute()

  const queueToggle = useToggleMutationQueue<boolean>({
    initialState: isThreadMuted,
    runMutation: async (_prev, shouldMute) => {
      if (shouldMute) {
        await threadMuteMutation.mutateAsync({
          uri: rootUri,
        })
        return true
      } else {
        await threadUnmuteMutation.mutateAsync({
          uri: rootUri,
        })
        return false
      }
    },
    onSuccess(finalIsMuted) {
      // finalize
      setThreadMute(rootUri, finalIsMuted)
    },
  })

  const queueMuteThread = useCallback(() => {
    // optimistically update
    setThreadMute(rootUri, true)
    return queueToggle(true)
  }, [setThreadMute, rootUri, queueToggle])

  const queueUnmuteThread = useCallback(() => {
    // optimistically update
    setThreadMute(rootUri, false)
    return queueToggle(false)
  }, [rootUri, setThreadMute, queueToggle])

  return [isThreadMuted, queueMuteThread, queueUnmuteThread] as const
}

function useThreadMuteMutation() {
  const appviewClient = useAppviewClient()
  return useMutation<
    {},
    Error,
    {uri: string} // the root post's uri
  >({
    mutationFn: async ({uri}) => {
      await appviewClient.call(app.bsky.graph.muteThread, {
        root: uri as AtUriString,
      })
      return {}
    },
  })
}

function useThreadUnmuteMutation() {
  const appviewClient = useAppviewClient()
  return useMutation<{}, Error, {uri: string}>({
    mutationFn: async ({uri}) => {
      await appviewClient.call(app.bsky.graph.unmuteThread, {
        root: uri as AtUriString,
      })
      return {}
    },
  })
}
