import {useRef, useState} from 'react'
import {type DidString} from '@atproto/syntax'
import {type QueryClient, useQueryClient} from '@tanstack/react-query'

import {
  getQuoteBlockForLink,
  getQuoteLink,
  getReplyBlock,
  type InteractionBlock as PublishInteractionBlock,
} from '#/lib/api/interactions'
import {useNonReactiveCallback} from '#/lib/hooks/useNonReactiveCallback'
import {
  accountNeedsEmailVerification,
  mayNeedEmailVerification,
} from '#/state/email-verification'
import {fetchAccountPost, PostNotFoundError} from '#/state/queries/post'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {useCheckEmailConfirmed} from '#/state/service-config'
import {
  SecondaryAccountSignedOutError,
  type SessionAccount,
  useGetAccountClients,
  useOtherSignedInAccounts,
  useSession,
} from '#/state/session'
import {
  type AccountStatusBlock,
  getAccountStatusBlock,
} from '#/state/session/account-status'
import {getOtherAccountDid} from '#/state/session/other-account'
import {type PostDraft} from '#/view/com/composer/state/composer'
import {type AgeAssuranceBlock} from '#/ageAssurance/types'
import {useAnalytics} from '#/analytics'
import {
  fetchActAsModerationOpts,
  fetchAgeAssuranceBlock,
  getAccountActBlock,
  getPostActBlock,
} from '#/features/actAsOtherAccount/eligibility'
import {app} from '#/lexicons'

/** The chosen posting account cannot act; see {@link getAccountStatusBlock}. */
export class PostingAccountStatusError extends Error {
  constructor(readonly block: AccountStatusBlock) {
    super(`The posting account cannot post: ${block}`)
    this.name = 'PostingAccountStatusError'
  }
}

/**
 * Why an account cannot post what replies to or quotes another post: by the
 * rules publishing applies (see `getReplyBlock` and `getQuoteBlock`), or,
 * posting as an account other than the current one, because its own
 * moderation would keep that post from view (see
 * {@link getPostActBlock}).
 */
export type InteractionBlock =
  | PublishInteractionBlock
  | 'reply-hidden-by-moderation'
  | 'quote-hidden-by-moderation'

/** Posting as the chosen account would reply to or quote a post it may not. */
export class PostingAccountInteractionError extends Error {
  constructor(readonly block: InteractionBlock) {
    super(`The posting account cannot post this: ${block}`)
    this.name = 'PostingAccountInteractionError'
  }
}

/** What the post being composed replies to and quotes. */
export type PostInteractions = {
  /** The AT-URI of the post being replied to. */
  replyTo?: string
  /**
   * The links each post of the thread would quote a post through; see
   * {@link getQuoteLinks}.
   */
  quoteLinks?: string[]
}

/**
 * The links through which a thread would quote posts, by the rules publishing
 * embeds them (see {@link getQuoteLink}).
 */
export function getQuoteLinks(posts: PostDraft[]): string[] {
  return posts.flatMap(post => {
    const link = getQuoteLink(post.embed)
    return link ? [link] : []
  })
}

/**
 * Why an account other than the current one cannot reply to and quote what
 * the post does, as that account sees them: by the rules publishing applies
 * (see {@link getReplyBlock} and {@link getQuoteBlockForLink}), read the way
 * publishing reads them, and by its own moderation settings (see
 * {@link getPostActBlock}). Rejects if that cannot be checked.
 */
async function getInteractionBlock({
  accountDid,
  interactions: {replyTo, quoteLinks = []},
  queryClient,
  getAccountClients,
}: {
  accountDid: DidString
  interactions: PostInteractions
  queryClient: QueryClient
  getAccountClients: GetAccountClients
}): Promise<InteractionBlock | undefined> {
  /*
   * The settings before the posts: reading them applies the labelers the
   * account subscribes to, so the posts carry their labels.
   */
  const [clients, moderationOpts] = await Promise.all([
    getAccountClients(accountDid),
    fetchActAsModerationOpts({did: accountDid, queryClient, getAccountClients}),
  ])
  /*
   * The publishing rules refuse posts the account can't see and blocks with
   * the author first, so what is left for `getPostActBlock` is moderation.
   */
  const isHiddenByModeration = (post: app.bsky.feed.defs.PostView) =>
    getPostActBlock(post, moderationOpts) === 'hidden-by-moderation'
  if (replyTo) {
    let parent: app.bsky.feed.defs.PostView
    try {
      parent = await fetchAccountPost({
        queryClient,
        getAccountClients,
        uri: replyTo,
        accountDid,
      })
    } catch (e) {
      if (e instanceof PostNotFoundError) {
        return 'reply-not-visible'
      }
      throw e
    }
    const replyBlock = getReplyBlock(parent)
    if (replyBlock) {
      return replyBlock
    }
    if (isHiddenByModeration(parent)) {
      return 'reply-hidden-by-moderation'
    }
  }
  for (const link of new Set(quoteLinks)) {
    const check = await getQuoteBlockForLink(queryClient, {
      url: link,
      clients,
      otherAccountDid: accountDid,
    })
    if (check.block) {
      return check.block
    }
    if (
      check.resolved?.type === 'record' &&
      check.resolved.kind === 'post' &&
      isHiddenByModeration(check.resolved.view)
    ) {
      return 'quote-hidden-by-moderation'
    }
  }
  return undefined
}

/**
 * The account a composer publishes as. Everything the composer reads or writes
 * for the post goes through it, so the account is always named.
 *
 * It starts as the current account and, where the feature is on, can be any
 * other signed-in account for this composer only; the app's current account
 * never changes.
 */
export function usePostingAccount() {
  // oxlint-disable-next-line bsky-internal/require-named-account -- the post is published as the current account until another is chosen
  const {currentAccount} = useSession()
  const otherAccounts = useOtherSignedInAccounts()
  const getAccountClients = useGetAccountClients()
  const checkEmailConfirmed = useCheckEmailConfirmed()
  const ax = useAnalytics()
  const queryClient = useQueryClient()
  /**
   * The account other than the current one selected to publish as, with its
   * handle as it was then, to name it by should it sign out or be removed.
   */
  const [selected, setSelected] = useState<{did: DidString; handle: string}>()
  /**
   * The selection as soon as it changes, ahead of the render that shows it,
   * for code that must act as the account selected by then.
   */
  const latestSelectedDidRef = useRef<DidString | undefined>(undefined)
  const setSelection = (next: SessionAccount | undefined) => {
    latestSelectedDidRef.current = next?.did
    setSelected(next && {did: next.did, handle: next.handle})
  }
  // The composer only opens with a session.
  const current = currentAccount!

  /*
   * A selected account that has since signed out or been removed is kept
   * rather than silently replaced by the current account, so publishing fails
   * instead of posting as the wrong account.
   */
  const did = selected?.did ?? current.did
  const findAccount = (accountDid: DidString) =>
    getOtherAccountDid(accountDid, current.did)
      ? otherAccounts.find(a => a.did === accountDid)
      : current
  const getLatestDid = useNonReactiveCallback(
    () => latestSelectedDidRef.current ?? current.did,
  )

  /**
   * Why age assurance keeps the account from using the app, if it does. The
   * current account is never kept out here: the app shows nothing else while
   * it is.
   */
  const getAgeAssuranceBlockFor = async (
    accountDid: DidString,
  ): Promise<AgeAssuranceBlock | undefined> => {
    if (!getOtherAccountDid(accountDid, current.did)) {
      return undefined
    }
    return fetchAgeAssuranceBlock({
      did: accountDid,
      queryClient,
      getAccountClients,
    })
  }

  /**
   * Why the account named cannot reply to or quote what `interactions` names,
   * as it sees them and by its own moderation settings, if it cannot. The
   * current account's own checks are left to publishing and the composer's
   * opening. Rejects if that cannot be checked.
   */
  const getInteractionBlockFor = async (
    accountDid: DidString,
    interactions: PostInteractions,
  ): Promise<InteractionBlock | undefined> => {
    if (
      !getOtherAccountDid(accountDid, current.did) ||
      !(interactions.replyTo || interactions.quoteLinks?.length)
    ) {
      return undefined
    }
    return getInteractionBlock({
      accountDid,
      interactions,
      queryClient,
      getAccountClients,
    })
  }

  return {
    /** The DID that will author the post, as of this render. */
    did,
    /**
     * The DID that will author the post as of now, including a selection made
     * since the last render. Read it where the post is tied to the account,
     * such as when an upload starts, rather than a `did` captured earlier.
     */
    getLatestDid,
    /** The account that will author the post, unless it has signed out. */
    account: findAccount(did),
    /**
     * The handle of the account that will author the post, also once it has
     * signed out, to name it by.
     */
    handle: findAccount(did)?.handle ?? selected?.handle ?? current.handle,
    /** Whether there is another signed-in account to choose. */
    canChoose:
      ax.features.enabled(ax.features.ActAsOtherAccountEnable) &&
      otherAccounts.length > 0,
    /** The accounts that can be chosen, current account first. */
    selectableAccounts: [current, ...otherAccounts],
    /**
     * Selects the account to publish as, unless it is taken down,
     * deactivated or still in the signup queue, age assurance keeps it from
     * using the app, or it still has to verify its email: it can only resolve any of these while it is the
     * current account. Another account is also refused if it cannot reply to
     * or quote what `interactions` names, as it sees them, or if its own
     * moderation would keep them from view. Rejects if any of that cannot be
     * checked.
     *
     * `isLocked` is asked when the selection would take effect, after any
     * checks, so the account does not change if something that ties the post
     * to the account was added while the checks ran.
     */
    async select(
      next: SessionAccount,
      {
        isLocked,
        interactions = {},
      }: {isLocked?: () => boolean; interactions?: PostInteractions} = {},
    ): Promise<
      | 'selected'
      | 'needs-email-verification'
      | {accountStatusBlock: AccountStatusBlock}
      | {ageAssuranceBlock: AgeAssuranceBlock}
      | {interactionBlock: InteractionBlock}
      | 'locked'
    > {
      const nextSelectedDid = getOtherAccountDid(next.did, current.did)
      if (nextSelectedDid) {
        const accountBlock = await getAccountActBlock({
          account: next,
          queryClient,
          getAccountClients,
        })
        if (accountBlock) {
          return accountBlock
        }
      }
      if (
        nextSelectedDid &&
        mayNeedEmailVerification({account: next, checkEmailConfirmed})
      ) {
        /*
         * Only the account's creation date can still exempt it. Read as the
         * account itself, which also proves its session works, and not cached:
         * the profile cache holds the current account's view of it.
         */
        const {appviewClient} = await getAccountClients(next.did)
        const profile = await appviewClient.call(app.bsky.actor.getProfile, {
          actor: next.did,
        })
        if (
          accountNeedsEmailVerification({
            account: next,
            accountCreatedAt: profile.createdAt,
            checkEmailConfirmed,
          })
        ) {
          return 'needs-email-verification'
        }
      }
      const interactionBlock = await getInteractionBlockFor(
        next.did,
        interactions,
      )
      if (interactionBlock) {
        return {interactionBlock}
      }
      if (nextSelectedDid !== latestSelectedDidRef.current && isLocked?.()) {
        return 'locked'
      }
      setSelection(nextSelectedDid ? next : undefined)
      return 'selected'
    },
    /** Go back to publishing as the current account. */
    reset() {
      setSelection(undefined)
    },
    /**
     * Why age assurance keeps the account named from using the app, if it
     * does; such an account must not publish. Rejects if that cannot be
     * checked.
     */
    getAgeAssuranceBlock: getAgeAssuranceBlockFor,
    /**
     * Throws a {@link PostingAccountInteractionError} if the account named
     * cannot reply to or quote what `interactions` names, which may have
     * changed since it was chosen; see `select`. Rejects if that cannot be
     * checked.
     */
    async assertCanInteract(
      accountDid: DidString,
      interactions: PostInteractions,
    ) {
      const block = await getInteractionBlockFor(accountDid, interactions)
      if (block) {
        throw new PostingAccountInteractionError(block)
      }
    },
    /**
     * Clients for the posting account, or the account named, its handle, and
     * the host its uploads reach. Rejects for an account other than the current one that
     * {@link getAccountStatusBlock} keeps from acting. That host is the
     * audience video service-auth tokens are minted for, the same value that
     * seeds the session's PDS routing; a mismatch would reject the upload.
     * Name the account when it must not depend on a selection that may not
     * have rendered yet.
     */
    async getClients(accountDid: DidString = did) {
      const account = findAccount(accountDid)
      if (!account) {
        throw new SecondaryAccountSignedOutError(accountDid)
      }
      const statusBlock = getOtherAccountDid(accountDid, current.did)
        ? getAccountStatusBlock(account)
        : undefined
      if (statusBlock) {
        throw new PostingAccountStatusError(statusBlock)
      }
      const clients = await getAccountClients(accountDid)
      return {
        ...clients,
        handle: account.handle,
        dispatchUrl: account.pdsUrl ?? account.service,
      }
    },
  }
}

export type PostingAccount = ReturnType<typeof usePostingAccount>
