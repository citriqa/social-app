import {type DidString} from '@atproto/syntax'
import {type QueryClient} from '@tanstack/react-query'

import {isInteractionBlocked} from '#/lib/moderation/blocked-and-muted'
import {
  fetchAccountPost,
  type PostAsAccountBlock,
  type PostInteractionAsAccountKind,
} from '#/state/queries/post'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {type SessionAccount} from '#/state/session'
import {
  type AccountStatusBlock,
  getAccountStatusBlock,
} from '#/state/session/account-status'
import {type app} from '#/lexicons'

/**
 * Why an account other than the current one cannot act from the current
 * account's session at all: its stored status (see
 * {@link getAccountStatusBlock}).
 */
export function getAccountActBlock(
  account: SessionAccount,
): {accountStatusBlock: AccountStatusBlock} | undefined {
  const accountStatusBlock = getAccountStatusBlock(account)
  if (accountStatusBlock) {
    return {accountStatusBlock}
  }
  return undefined
}

/**
 * Why an account other than the current one cannot act on a post it can see,
 * given its own view of the post: a block stands between it and the author.
 * A post it can't see is refused before this, when reading it rejects with
 * `PostNotFoundError`.
 */
export function getPostActBlock(
  post: app.bsky.feed.defs.PostView,
  {
    ignoreBlocks = false,
  }: {
    /**
     * For saving a post, which the current account may do across a block
     * too.
     */
    ignoreBlocks?: boolean
  } = {},
): PostAsAccountBlock | undefined {
  if (!ignoreBlocks && isInteractionBlocked(post.author)) {
    return 'blocked'
  }
  return undefined
}

/** A post as an account sees it. */
export type PostForAccount = {
  post: app.bsky.feed.defs.PostView
}

/**
 * The post as an account other than the current one sees it, read afresh,
 * for deciding what it may do with the post (see
 * {@link getInteractionBlock}). Read once per action, so the check and the
 * action agree. Rejects if it cannot be read, with `PostNotFoundError` if the
 * account can't see the post.
 */
export async function readPostForAccount({
  did,
  uri,
  queryClient,
  getAccountClients,
}: {
  did: DidString
  uri: string
  queryClient: QueryClient
  getAccountClients: GetAccountClients
}): Promise<PostForAccount> {
  const post = await fetchAccountPost({
    queryClient,
    getAccountClients,
    uri,
    accountDid: did,
  })
  return {post}
}

/**
 * Why the account may not add the interaction to the post it read (see
 * {@link getPostActBlock}); it may still undo one. Saving ignores blocks, as
 * it does for the current account.
 */
export function getInteractionBlock(
  {post}: PostForAccount,
  kind: PostInteractionAsAccountKind,
): PostAsAccountBlock | undefined {
  return getPostActBlock(post, {ignoreBlocks: kind === 'bookmark'})
}
