import {useState} from 'react'
import {type DidString} from '@atproto/syntax'

import {
  accountNeedsEmailVerification,
  mayNeedEmailVerification,
} from '#/state/email-verification'
import {useCheckEmailConfirmed} from '#/state/service-config'
import {
  SecondaryAccountSignedOutError,
  type SessionAccount,
  useGetAccountClients,
  useOtherSignedInAccounts,
  useSession,
} from '#/state/session'
import {useAnalytics} from '#/analytics'
import {app} from '#/lexicons'

/**
 * The account a composer publishes as. Everything the composer reads or writes
 * for the post goes through it, so the account is always named.
 *
 * It starts as the current account and, where the feature is on, can be any
 * other signed-in account for this composer only; the app's current account
 * never changes.
 */
export function usePostingAccount() {
  const {currentAccount} = useSession()
  const otherAccounts = useOtherSignedInAccounts()
  const getAccountClients = useGetAccountClients()
  const checkEmailConfirmed = useCheckEmailConfirmed()
  const ax = useAnalytics()
  const [selectedDid, setSelectedDid] = useState<DidString>()
  // The composer only opens with a session.
  const current = currentAccount!

  /*
   * A selected account that has since signed out or been removed is kept
   * rather than silently replaced by the current account, so publishing fails
   * instead of posting as the wrong account.
   */
  const did = selectedDid ?? current.did
  const findAccount = (accountDid: DidString) =>
    accountDid === current.did
      ? current
      : otherAccounts.find(a => a.did === accountDid)

  return {
    /** The DID that will author the post. */
    did,
    /** The account that will author the post, unless it has signed out. */
    account: findAccount(did),
    /** Whether there is another signed-in account to choose. */
    canChoose:
      ax.features.enabled(ax.features.ActAsOtherAccountEnable) &&
      otherAccounts.length > 0,
    /** The accounts that can be chosen, current account first. */
    selectableAccounts: [current, ...otherAccounts],
    /**
     * Selects the account to publish as, unless it still has to verify its
     * email: it can only do that while it is the current account. Rejects if
     * that cannot be checked.
     */
    async select(
      next: SessionAccount,
    ): Promise<'selected' | 'needs-email-verification'> {
      if (
        next.did !== current.did &&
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
      setSelectedDid(next.did === current.did ? undefined : next.did)
      return 'selected'
    },
    /** Go back to publishing as the current account. */
    reset() {
      setSelectedDid(undefined)
    },
    /**
     * Clients for the posting account, or the account named, and the host its
     * uploads reach. That host is the audience video service-auth tokens are
     * minted for, the same value that seeds the session's PDS routing; a
     * mismatch would reject the upload. Name the account when it must not
     * depend on a selection that may not have rendered yet.
     */
    async getClients(accountDid: DidString = did) {
      const account = findAccount(accountDid)
      if (!account) {
        throw new SecondaryAccountSignedOutError(accountDid)
      }
      const clients = await getAccountClients(accountDid)
      return {...clients, dispatchUrl: account.pdsUrl ?? account.service}
    },
  }
}

export type PostingAccount = ReturnType<typeof usePostingAccount>
