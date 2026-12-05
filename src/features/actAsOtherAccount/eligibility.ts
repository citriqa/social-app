import {type DidString} from '@atproto/syntax'
import {type ModerationOpts} from '@bsky/sdk/moderation'
import {type QueryClient} from '@tanstack/react-query'

import {isInteractionBlocked} from '#/lib/moderation/blocked-and-muted'
import {fetchModerationOptsForAccount} from '#/state/preferences/moderation-opts'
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
import {ageAssuranceForAccountQueryOptions} from '#/ageAssurance/state'
import {
  type AgeAssuranceBlock,
  getAgeAssuranceBlock,
} from '#/ageAssurance/types'
import {type app} from '#/lexicons'
import {isPostHiddenFromAccount} from './moderation'

/**
 * Why age assurance keeps an account from using the app, if it does; such an
 * account must not act from another account's session either. Rejects if
 * that cannot be checked.
 */
export async function fetchAgeAssuranceBlock({
  did,
  queryClient,
  getAccountClients,
}: {
  did: DidString
  queryClient: QueryClient
  getAccountClients: GetAccountClients
}): Promise<AgeAssuranceBlock | undefined> {
  const ageAssurance = await queryClient.fetchQuery(
    ageAssuranceForAccountQueryOptions({did, getAccountClients}),
  )
  return getAgeAssuranceBlock(ageAssurance.state)
}

/**
 * Why an account other than the current one cannot act from the current
 * account's session at all: its stored status (see
 * {@link getAccountStatusBlock}), checked first as it needs no request, or its
 * age assurance (see {@link fetchAgeAssuranceBlock}). Rejects if that cannot
 * be checked.
 */
export async function getAccountActBlock({
  account,
  queryClient,
  getAccountClients,
}: {
  account: SessionAccount
  queryClient: QueryClient
  getAccountClients: GetAccountClients
}): Promise<
  | {accountStatusBlock: AccountStatusBlock}
  | {ageAssuranceBlock: AgeAssuranceBlock}
  | undefined
> {
  const accountStatusBlock = getAccountStatusBlock(account)
  if (accountStatusBlock) {
    return {accountStatusBlock}
  }
  const ageAssuranceBlock = await fetchAgeAssuranceBlock({
    did: account.did,
    queryClient,
    getAccountClients,
  })
  if (ageAssuranceBlock) {
    return {ageAssuranceBlock}
  }
  return undefined
}

/**
 * Why an account other than the current one cannot act on a post it can see,
 * given its own view of the post and its own moderation settings: a block
 * stands between it and the author, or its moderation hides the post for good
 * (see {@link isPostHiddenFromAccount}). Posts it could reveal are allowed. A
 * post it can't see is refused before this, when reading it rejects with
 * `PostNotFoundError`.
 */
export function getPostActBlock(
  post: app.bsky.feed.defs.PostView,
  moderationOpts: ModerationOpts,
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
  if (isPostHiddenFromAccount(post, moderationOpts)) {
    return 'hidden-by-moderation'
  }
  return undefined
}

/**
 * The account's own moderation settings, as {@link getPostActBlock} needs
 * them. Posts hidden on this device are left out: the account could reveal
 * them, so they never stop it.
 */
export function fetchActAsModerationOpts({
  did,
  queryClient,
  getAccountClients,
}: {
  did: DidString
  queryClient: QueryClient
  getAccountClients: GetAccountClients
}) {
  return fetchModerationOptsForAccount({
    did,
    queryClient,
    getAccountClients,
    hiddenPosts: undefined,
  })
}

/** A post as an account sees it, and that account's moderation settings. */
export type PostForAccount = {
  post: app.bsky.feed.defs.PostView
  moderationOpts: ModerationOpts
}

/**
 * The post as an account other than the current one sees it, read afresh,
 * with its moderation settings, for deciding what it may do with the post
 * (see {@link getInteractionBlock}). Read once per action, so the check and
 * the action agree. Rejects if either cannot be read, with
 * `PostNotFoundError` if the account can't see the post.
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
  /*
   * The settings first: reading them applies the labelers the account
   * subscribes to, so the post read next carries their labels.
   */
  const moderationOpts = await fetchActAsModerationOpts({
    did,
    queryClient,
    getAccountClients,
  })
  const post = await fetchAccountPost({
    queryClient,
    getAccountClients,
    uri,
    accountDid: did,
  })
  return {post, moderationOpts}
}

/**
 * Why the account may not add the interaction to the post it read (see
 * {@link getPostActBlock}); it may still undo one. Saving ignores blocks, as
 * it does for the current account.
 */
export function getInteractionBlock(
  {post, moderationOpts}: PostForAccount,
  kind: PostInteractionAsAccountKind,
): PostAsAccountBlock | undefined {
  return getPostActBlock(post, moderationOpts, {
    ignoreBlocks: kind === 'bookmark',
  })
}
