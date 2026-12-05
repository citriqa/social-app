import {type SessionData} from '@atproto/lex-password-session'
import {type DidString} from '@atproto/syntax'

import {type PersistedAccount} from '#/state/persisted'
import {type Metrics} from '#/analytics/metrics'
import {type AccountClients} from './secondary-sessions'

export type SessionAccount = PersistedAccount

declare const refreshJwtBrand: unique symbol
/**
 * A refresh token as held by a stored account or a live session, obtained with
 * {@link refreshJwtOf}. Reports about a specific token carry this type, so they
 * can only name a token that was actually observed there, never an access
 * token or an arbitrary string.
 */
export type RefreshJwt = string & {readonly [refreshJwtBrand]: true}

/** The refresh token of a live session. */
export function refreshJwtOf(source: SessionData): RefreshJwt
/** The refresh token of a stored account, if it is signed in. */
export function refreshJwtOf(source: SessionAccount): RefreshJwt | undefined
export function refreshJwtOf(
  source: SessionData | SessionAccount,
): RefreshJwt | undefined {
  return source.refreshJwt as RefreshJwt | undefined
}

/** Session-change events understood by the reducer and logging hooks. */
export type AtpSessionEvent = 'update' | 'expired' | 'network-error'

export type SessionStateContext = {
  accounts: SessionAccount[]
  currentAccount: SessionAccount | undefined
  hasSession: boolean
}

export type SessionApiContext = {
  createAccount: (
    props: {
      service: string
      email: string
      password: string
      handle: string
      birthDate: Date
      inviteCode?: string
      verificationPhone?: string
      verificationCode?: string
    },
    metrics: Metrics['account:create:success'],
  ) => Promise<void>
  login: (
    props: {
      service: string
      identifier: string
      password: string
      authFactorToken?: string | undefined
    },
    logContext: Metrics['account:loggedIn']['logContext'],
  ) => Promise<void>
  logoutCurrentAccount: (
    logContext: Metrics['account:loggedOut']['logContext'],
  ) => void
  logoutEveryAccount: (
    logContext: Metrics['account:loggedOut']['logContext'],
  ) => void
  /**
   * Makes `account` current. It is resumed from its tokens as stored, not
   * from the tokens passed in, which may have been rotated since. Resolves
   * without switching if the account is signed out or removed meanwhile, or
   * if newer session work superseded the switch.
   */
  resumeSession: (
    account: SessionAccount,
    isSwitchingAccounts?: boolean,
  ) => Promise<void>
  removeAccount: (account: SessionAccount) => void
  /**
   * Calls `getSession` and patches the email fields of the current account.
   * Unlike `resumeSession`, this does not rotate tokens or rebuild the session,
   * so it produces no session-change side effects.
   */
  partialRefreshSession: () => Promise<void>
  /**
   * Rotates the session's tokens and resolves with the resulting account
   * snapshot, or `undefined` when logged out.
   *
   * Rejects when nothing was rotated, so a resolved promise means "tokens
   * rotated". Every caller relies on that: the verification dialogs close on
   * resolution, and `SignupQueued` re-checks the token scope.
   *
   * The snapshot is returned rather than read off `currentAccount`, because the
   * session's `onUpdated` hook -> `store.dispatch` path is a render cycle away
   * and `SignupQueued` branches synchronously on the fresh `accessJwt`.
   */
  refreshSession: () => Promise<SessionAccount | undefined>
  /**
   * Clients that act as a signed-in account: the live session's for the
   * current account, a secondary session's for any other. Reads the accounts
   * as stored when called, not as last rendered; for an account being
   * switched to, waits until the switch has settled. Rejects with
   * `SecondaryAccountSignedOutError` for an account that is not signed in.
   *
   * A secondary session's clients already handed out keep working for
   * requests made with their access token after the account becomes current
   * or its tokens are rotated elsewhere, so an action spanning several
   * requests can finish. They stop once the account signs out. The live
   * session's stop once another account becomes current.
   */
  getAccountClients: (did: DidString) => Promise<AccountClients>
  /**
   * The current account's DID as stored when called, not as last rendered,
   * for code that outlives the render it started in, such as a toast's button
   * that must only act while the account it was shown for is still current.
   */
  getCurrentAccountDid: () => DidString | undefined
}
