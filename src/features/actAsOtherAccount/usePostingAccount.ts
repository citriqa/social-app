import {useState} from 'react'
import {type DidString} from '@atproto/syntax'
import {useQueryClient} from '@tanstack/react-query'

import {accountNeedsEmailVerification} from '#/lib/email-verification'
import {STALE} from '#/state/queries'
import {RQKEY as profileQueryKey} from '#/state/queries/profile'
import {useCheckEmailConfirmed} from '#/state/service-config'
import {
  SecondaryAccountSignedOutError,
  type SessionAccount,
  useGetAccountClients,
  useOtherSignedInAccounts,
  useSession,
} from '#/state/session'
import {app} from '#/lexicons'

/**
 * The account a composer publishes as. It starts as the current account and
 * can be pointed at any other signed-in account for this composer only; the
 * app's current account never changes.
 */
export function usePostingAccount() {
  const {currentAccount} = useSession()
  const otherAccounts = useOtherSignedInAccounts()
  const getAccountClients = useGetAccountClients()
  const [selectedDid, setSelectedDid] = useState<DidString>()
  const checkEmailConfirmed = useCheckEmailConfirmed()
  const queryClient = useQueryClient()

  /*
   * A selected account that has since signed out or been removed is kept
   * rather than silently replaced by the current account, so publishing fails
   * instead of posting as the wrong account.
   */
  const did = selectedDid ?? currentAccount?.did
  const findAccount = (accountDid: DidString | undefined) =>
    accountDid === currentAccount?.did
      ? currentAccount
      : otherAccounts.find(a => a.did === accountDid)

  return {
    /** The DID that will author the post. */
    did,
    /** Whether there is another signed-in account to choose. */
    canChoose: !!currentAccount && otherAccounts.length > 0,
    /** The accounts that can be chosen, current account first. */
    selectableAccounts: currentAccount
      ? [currentAccount, ...otherAccounts]
      : [],
    /**
     * Selects the account to publish as, unless it still has to verify its
     * email: it can only do that while it is the current account. Rejects if
     * that cannot be checked.
     */
    async select(
      next: SessionAccount,
    ): Promise<'selected' | 'needs-email-verification'> {
      if (next.did !== currentAccount?.did) {
        // Only an account's creation date can exempt it, so fetch it if needed.
        const mayNeedVerification = accountNeedsEmailVerification({
          account: next,
          accountCreatedAt: new Date().toISOString(),
          checkEmailConfirmed,
        })
        if (mayNeedVerification) {
          const profile = await queryClient.fetchQuery({
            queryKey: profileQueryKey(next.did),
            staleTime: STALE.SECONDS.THIRTY,
            queryFn: async () => {
              // Read as the account itself, which also proves its session works.
              const {appviewClient} = await getAccountClients(next.did)
              return appviewClient.call(app.bsky.actor.getProfile, {
                actor: next.did,
              })
            },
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
      }
      setSelectedDid(next.did === currentAccount?.did ? undefined : next.did)
      return 'selected'
    },
    /** Go back to publishing as the current account. */
    reset() {
      setSelectedDid(undefined)
    },
    /**
     * Clients for an account, and the host its uploads target. Defaults to the
     * posting account; pass a DID when the target must not depend on a
     * selection that may not have rendered yet.
     */
    async getClients(accountDid: DidString | undefined = did) {
      const account = findAccount(accountDid)
      if (!accountDid || !account) {
        throw new SecondaryAccountSignedOutError(accountDid ?? 'unknown')
      }
      const clients = await getAccountClients(accountDid)
      return {
        ...clients,
        /**
         * The audience video service-auth tokens are minted for. It must be
         * the host uploads actually reach, or the upload is rejected.
         */
        dispatchUrl: account.pdsUrl ?? account.service,
      }
    },
  }
}

export type PostingAccount = ReturnType<typeof usePostingAccount>
