import {useContext} from 'react'
import {type DidString} from '@atproto/syntax'

import {useSession} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {ViewerAccountContext} from './viewerAccountContext'

export {
  type OtherViewerAccount,
  useOtherViewerAccount,
  useOtherViewerAccountDid,
} from './viewerAccountContext'

/**
 * Marks the content below as read as `accountDid`, such as link and quote
 * previews in the composer read as the account posting. Shared components
 * below it then read anything else they need as that account, and write
 * nothing read as another account into the current account's caches.
 */
export function ViewerAccountProvider({
  accountDid,
  handle,
  children,
}: {
  accountDid: DidString
  /** Its handle. */
  handle: string
  children: React.ReactNode
}) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const otherAccount = otherAccountDid
    ? {did: otherAccountDid, handle}
    : undefined
  return (
    <ViewerAccountContext.Provider value={{accountDid, otherAccount}}>
      {children}
    </ViewerAccountContext.Provider>
  )
}

/**
 * The account the content here was read as: the one set by the nearest
 * {@link ViewerAccountProvider}, else the current account.
 */
export function useViewerAccountDid(): DidString | undefined {
  const accountDid = useContext(ViewerAccountContext)?.accountDid
  // oxlint-disable-next-line bsky-internal/require-named-account -- the current account is the viewer unless one is set
  const {currentAccount} = useSession()
  return accountDid ?? currentAccount?.did
}
