import {useEffect} from 'react'
import {useQueryClient} from '@tanstack/react-query'

import {getQueryOtherAccountViewer} from '#/state/queries/util'
import {forgetWrittenInteractions} from '#/state/queries/written-interactions'
import {isAccountSignedIn, useSession} from '#/state/session'
import {getOtherAccountDid} from '#/state/session/other-account'

/**
 * Removes what the current account's query client holds as read by other
 * accounts that are no longer signed in, whether they were removed or signed
 * out here or in another tab. Reads as an account are keyed by
 * `createViewerQueryKey` with its DID as the viewer, whatever their root.
 * Also forgets the interactions written as accounts that are no longer other
 * signed-in accounts (see `forgetWrittenInteractions`).
 */
export function useRemoveSignedOutAccountQueries() {
  const queryClient = useQueryClient()
  const {accounts, currentAccount} = useSession()
  useEffect(() => {
    const signedIn = new Set<string>(
      accounts.filter(isAccountSignedIn).map(account => account.did),
    )
    forgetWrittenInteractions(
      did =>
        !!getOtherAccountDid(did, currentAccount?.did) && signedIn.has(did),
    )
    queryClient.removeQueries({
      predicate: query => {
        const viewer = getQueryOtherAccountViewer(
          query.queryKey,
          currentAccount?.did,
        )
        return !!viewer && !signedIn.has(viewer)
      },
    })
  }, [queryClient, accounts, currentAccount?.did])
}
