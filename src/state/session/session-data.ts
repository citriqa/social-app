import {
  extractPdsEndpoint,
  type SessionData,
} from '@atproto/lex-password-session'
import {type DidString} from '@atproto/syntax'
import {jwtDecode} from 'jwt-decode'

import {BSKY_SERVICE} from '#/lib/constants'
import {isJwtExpired} from '#/lib/jwt'
import {hasProp} from '#/lib/type-guards'
import {getOtherAccountDid} from './other-account'
import {type SessionAccount} from './types'

/** Whether an access token was issued for a queued (waitlisted) signup. */
export function isSignupQueued(accessJwt: string | undefined) {
  if (accessJwt) {
    const sessData = jwtDecode(accessJwt)
    return (
      hasProp(sessData, 'scope') &&
      sessData.scope === 'com.atproto.signupQueued'
    )
  }
  return false
}

/**
 * Convert live `PasswordSession` session data into the persisted
 * `SessionAccount` snapshot.
 *
 * The object literal's field order is load-bearing: the reducer's
 * `JSON.stringify` fast path and the session test snapshots depend on
 * byte-stable serialization. `service` and `pdsUrl` are normalized through
 * `new URL().toString()` for a stable trailing slash.
 *
 * `pdsUrl` comes from the DID document or a pre-refresh stored value. It does
 * not fall back to the login service.
 */
export function sessionDataToSessionAccount(
  session: SessionData | null | undefined,
  service: string,
  storedPdsUrl?: string,
): SessionAccount | undefined {
  if (!session) {
    return undefined
  }
  const normalizedService = new URL(service).toString()
  const pdsUrl = extractPdsEndpoint(session.didDoc) ?? storedPdsUrl
  return {
    service: normalizedService,
    did: session.did,
    handle: session.handle,
    email: session.email,
    emailConfirmed: session.emailConfirmed || false,
    emailAuthFactor: session.emailAuthFactor || false,
    refreshJwt: session.refreshJwt,
    accessJwt: session.accessJwt,
    signupQueued: isSignupQueued(session.accessJwt),
    active: session.active,
    status: session.status,
    pdsUrl: pdsUrl ? new URL(pdsUrl).toString() : undefined,
    isSelfHosted: !normalizedService.startsWith(BSKY_SERVICE),
  }
}

/** Convert a persisted account into data suitable for `PasswordSession`. */
export function sessionAccountToSessionData(
  account: SessionAccount,
): SessionData {
  return {
    accessJwt: account.accessJwt ?? '',
    active: account.active ?? true,
    did: account.did,
    email: account.email,
    emailAuthFactor: account.emailAuthFactor,
    emailConfirmed: account.emailConfirmed,
    handle: account.handle as SessionData['handle'],
    refreshJwt: account.refreshJwt ?? '',
    status: account.status,
    service: account.service,
  }
}

export function isSessionExpired(account: SessionAccount) {
  return account.accessJwt ? isJwtExpired(account.accessJwt) : true
}

/**
 * Whether a stored account holds tokens at all, expired or not. Session
 * bookkeeping (persisting, syncing between tabs, resuming, signing out on the
 * server) goes by this: a token past its expiry is still the account's until
 * the server rejects it. What the user may act as goes by
 * {@link isAccountSignedIn} instead.
 */
export function hasSessionTokens(account: SessionAccount) {
  return !!account.refreshJwt
}

/** The account signed out: the same entry without its tokens. */
export function withoutSessionTokens(account: SessionAccount): SessionAccount {
  return {...account, accessJwt: undefined, refreshJwt: undefined}
}

/**
 * Whether a stored account still holds a session the app can act with. Judged
 * by the refresh token's own expiry only; the server may still have revoked
 * it, which surfaces when the session is next used. Session bookkeeping uses
 * {@link hasSessionTokens} instead.
 */
export function isAccountSignedIn(account: SessionAccount) {
  return !!account.refreshJwt && !isJwtExpired(account.refreshJwt)
}

/**
 * Signed-in accounts other than the current one. Taken-down, deactivated and
 * signup-queued accounts are included, so a picker can explain why they
 * cannot act (see `getAccountStatusBlock` in `./account-status`) rather than
 * leave them out unseen.
 */
export function getOtherSignedInAccounts(
  accounts: readonly SessionAccount[],
  currentDid: DidString | undefined,
): SessionAccount[] {
  return accounts.filter(
    a => getOtherAccountDid(a.did, currentDid) && isAccountSignedIn(a),
  )
}
