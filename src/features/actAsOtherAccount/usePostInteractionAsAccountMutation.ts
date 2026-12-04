import {type AtUriString} from '@atproto/syntax'
import {deleteLike, deleteRepost, like, repost} from '@bsky/sdk'
import {useMutation} from '@tanstack/react-query'

import {type SessionAccount, useGetAccountClients} from '#/state/session'
import {app} from '#/lexicons'

export type PostInteractionAsAccountKind = 'like' | 'repost' | 'bookmark'

export type PostInteractionAsAccountVariables = {
  account: SessionAccount
  kind: PostInteractionAsAccountKind
  post: {uri: string; cid: string}
  /**
   * Not accepted: `via` credits the repost the current account saw the post
   * through, which the acting account did not.
   */
  via?: never
}

export type PostInteractionAsAccountResult = {
  /** Whether the account has the interaction on the post afterwards. */
  active: boolean
}

/**
 * Thrown when the acting account cannot see the post, or a block stands
 * between it and the author: the appview would ignore the interaction.
 */
export class PostNotVisibleToAccountError extends Error {
  name = 'PostNotVisibleToAccountError'
}

/**
 * Toggle a like, repost or bookmark on a post as another signed-in account,
 * without switching to it.
 *
 * The current account's viewer state says nothing about the other account's,
 * so that account's own view of the post decides whether this adds or removes
 * the interaction. The current account's caches are left untouched: its own
 * viewer state does not change, and counts catch up on the next fetch.
 */
export function usePostInteractionAsAccountMutation() {
  const getAccountClients = useGetAccountClients()
  return useMutation<
    PostInteractionAsAccountResult,
    Error,
    PostInteractionAsAccountVariables
  >({
    mutationFn: async ({
      account,
      kind,
      post,
    }): Promise<PostInteractionAsAccountResult> => {
      const {appviewClient, pdsClient} = await getAccountClients(account.did)
      const uri = post.uri as AtUriString
      const {posts} = await appviewClient.call(app.bsky.feed.getPosts, {
        uris: [uri],
      })
      const viewer = posts[0]?.viewer
      const authorViewer = posts[0]?.author.viewer
      if (
        !viewer ||
        authorViewer?.blocking ||
        authorViewer?.blockedBy ||
        authorViewer?.blockingByList
      ) {
        throw new PostNotVisibleToAccountError()
      }

      switch (kind) {
        case 'like':
          if (viewer.like) {
            await pdsClient.call(deleteLike, viewer.like)
            return {active: false}
          }
          await pdsClient.call(like, {uri, cid: post.cid})
          return {active: true}
        case 'repost':
          if (viewer.repost) {
            await pdsClient.call(deleteRepost, viewer.repost)
            return {active: false}
          }
          await pdsClient.call(repost, {uri, cid: post.cid})
          return {active: true}
        case 'bookmark':
          if (viewer.bookmarked) {
            await appviewClient.call(app.bsky.bookmark.deleteBookmark, {uri})
            return {active: false}
          }
          await appviewClient.call(app.bsky.bookmark.createBookmark, {
            uri,
            cid: post.cid,
          })
          return {active: true}
      }
    },
  })
}
