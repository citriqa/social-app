import {type DidString} from '@atproto/syntax'

import {
  moderationOptsOverrideContext,
  useModerationOptsForAccount,
} from '#/state/preferences/moderation-opts'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {ViewerAccountProvider} from './ViewerAccount'

/**
 * Shows everything in the composer as the account posting sees it: content is
 * read as that account (see {@link ViewerAccountProvider}) and, when it is not
 * the current account, moderated with its settings: mention suggestions, the
 * quoted post, the post replied to, link previews. Both are set here so they
 * always name the same account.
 */
export function PostingAccountViewProvider({
  accountDid,
  handle,
  children,
}: {
  /** The account the post will be published as. */
  accountDid: DidString
  /** Its handle. */
  handle: string
  children: React.ReactNode
}) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const moderationOpts = useModerationOptsForAccount(accountDid)
  return (
    <ViewerAccountProvider accountDid={accountDid} handle={handle}>
      <moderationOptsOverrideContext.Provider
        value={otherAccountDid ? moderationOpts : undefined}>
        {children}
      </moderationOptsOverrideContext.Provider>
    </ViewerAccountProvider>
  )
}
