import {hasSessionTokens, withoutSessionTokens} from './session-data'
import {type SessionAccount} from './types'

/**
 * Merge the accounts a tab is about to persist with the latest stored ones.
 *
 * Each tab persists its whole accounts list, and a tab that has not yet
 * received another tab's write still holds the accounts and tokens from
 * before it. Writing that list as-is could bring back an account another tab
 * removed, or tokens another tab cleared or replaced. So a tab's write only
 * carries what this tab changed, and only where storage still holds what the
 * change was based on; everything else keeps the stored value.
 *
 * When in doubt the stored value wins, so the worst case is a sign-out, never
 * a resurrected account or session.
 */
export function mergeAccountsForWrite({
  prev,
  next,
  stored,
  signedOutEveryAccount = false,
}: {
  /** This tab's accounts before the change. */
  prev: SessionAccount[]
  /** This tab's accounts after the change. */
  next: SessionAccount[]
  /** The latest accounts in storage. */
  stored: SessionAccount[]
  /** Whether the change signs out every account, including unknown ones. */
  signedOutEveryAccount?: boolean
}): SessionAccount[] {
  const merged: SessionAccount[] = []
  for (const account of next) {
    const before = prev.find(a => a.did === account.did)
    const inStorage = stored.find(a => a.did === account.did)
    if (!before || (!hasSessionTokens(before) && hasSessionTokens(account))) {
      /*
       * Only a sign-in in this tab adds an account or gives a signed-out one
       * tokens: resuming needs stored tokens, and nothing else adds them.
       */
      merged.push(account)
    } else if (!inStorage) {
      // Removed by another tab.
    } else if (JSON.stringify(account) === JSON.stringify(before)) {
      // Not changed here, so this tab's copy may be stale.
      merged.push(inStorage)
    } else if (!hasSessionTokens(account)) {
      // Signed out here. Clearing tokens is always safe.
      merged.push(withoutSessionTokens(inStorage))
    } else if (inStorage.refreshJwt === before.refreshJwt) {
      merged.push(account)
    } else {
      // Storage moved on (signed out or rotated elsewhere) since this tab's copy.
      merged.push(inStorage)
    }
  }
  for (const account of stored) {
    if (
      prev.some(a => a.did === account.did) ||
      next.some(a => a.did === account.did)
    ) {
      continue
    }
    // Added by another tab.
    merged.push(signedOutEveryAccount ? withoutSessionTokens(account) : account)
  }
  return merged
}
