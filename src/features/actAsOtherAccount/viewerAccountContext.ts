import {createContext, useContext} from 'react'
import {type DidString} from '@atproto/syntax'

/*
 * Kept apart from `ViewerAccount`, which reads the session, so that shared
 * components can ask whose view they show without loading it.
 */

/** A signed-in account other than the current one that content was read as. */
export type OtherViewerAccount = {
  did: DidString
  /** Its handle, to name it by in what is shown. */
  handle: string
}

/**
 * The signed-in account whose view the content below was read as, when that
 * is set explicitly, and the same account if it is not the current one.
 * Unset, content is the current account's view. Resolved by
 * `ViewerAccountProvider`, so that content outside one, which is most of the
 * app, need not read the session to know it shows the current account's view.
 */
export const ViewerAccountContext = createContext<
  | {
      accountDid: DidString
      otherAccount: OtherViewerAccount | undefined
    }
  | undefined
>(undefined)
ViewerAccountContext.displayName = 'ViewerAccountContext'

/**
 * The account the content here was read as, if that is an account other than
 * the current one; otherwise undefined. When set, what the content shows must
 * not be written into the current account's caches, and anything else it
 * needs must be read as this account.
 */
export function useOtherViewerAccountDid(): DidString | undefined {
  return useOtherViewerAccount()?.did
}

/**
 * As {@link useOtherViewerAccountDid}, with the account's handle, for naming
 * it.
 */
export function useOtherViewerAccount(): OtherViewerAccount | undefined {
  return useContext(ViewerAccountContext)?.otherAccount
}
