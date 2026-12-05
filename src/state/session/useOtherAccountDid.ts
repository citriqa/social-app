import {type DidString} from '@atproto/syntax'

import {useSession} from '#/state/session'
import {getOtherAccountDid} from '#/state/session/other-account'

/** {@link getOtherAccountDid} against the current account. */
export function useOtherAccountDid(
  accountDid: DidString | undefined,
): DidString | undefined {
  const {currentAccount} = useSession()
  return getOtherAccountDid(accountDid, currentAccount?.did)
}
