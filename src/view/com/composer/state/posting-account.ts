import {useGetAccountClients, useSession} from '#/state/session'

/**
 * The account a composer publishes as. Everything the composer reads or writes
 * for the post goes through it, so the account is always named.
 */
export function usePostingAccount() {
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  // The composer only opens with a session.
  const account = currentAccount!

  return {
    /** The DID that will author the post. */
    did: account.did,
    /**
     * Clients for the posting account, and the host its uploads reach. That
     * host is the audience video service-auth tokens are minted for, the same
     * value that seeds the session's PDS routing; a mismatch would reject the
     * upload.
     */
    async getClients() {
      const clients = await getAccountClients(account.did)
      return {...clients, dispatchUrl: account.pdsUrl ?? account.service}
    },
  }
}
