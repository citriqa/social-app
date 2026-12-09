import {useState} from 'react'
import {type DidString} from '@atproto/syntax'

/**
 * The account picked to post as while it is checked, before it becomes the
 * posting account. The composer shows the checks running on the avatar and
 * keeps the post from being published meanwhile, since it would go out as
 * the account selected before.
 */
export function usePendingPostingAccount() {
  const [pending, setPending] = useState<{did: DidString; handle: string}>()
  return {
    /** The account being checked, if any. */
    pending,
    /** Runs the checks for `account`, which is pending until they settle. */
    async whilePending<T>(
      account: {did: DidString; handle: string},
      check: () => Promise<T>,
    ) {
      setPending({did: account.did, handle: account.handle})
      try {
        return await check()
      } finally {
        setPending(undefined)
      }
    },
  }
}
