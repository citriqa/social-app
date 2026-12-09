import {PasswordSession} from '@atproto/lex-password-session'

import {createLexClient} from '#/lib/lexClient'
import {unregisterPushToken} from '#/lib/notifications/notifications'
import * as persisted from '#/state/persisted'
import {networkAwareFetch} from './network'
import {
  hasSessionTokens,
  isSessionExpired,
  sessionAccountToSessionData,
} from './session-data'
import {type SessionAccount} from './types'

export {isSessionExpired, isSignupQueued} from './session-data'

export function readLastActiveAccount() {
  const {currentAccount, accounts} = persisted.get('session')
  return accounts.find(a => a.did === currentAccount?.did)
}

/**
 * A single-use session for {@link signOutOnServer}, with no lifecycle hooks,
 * so nothing it does can touch stored state or the live session. A stored
 * access token that has expired is refreshed first, so the push token can be
 * unregistered with it; a rejected one is refreshed by the session itself.
 */
async function createSignOutSession(account: SessionAccount) {
  const session = new PasswordSession(sessionAccountToSessionData(account), {
    fetch: networkAwareFetch,
  })
  if (isSessionExpired(account)) {
    // Resolves with the stored tokens on a transient failure.
    await session.refresh().catch(() => {})
  }
  return session
}

/**
 * Revoke `session` on the server, and every other refresh token of the
 * account's `generations`: the server keeps accepting a replaced refresh token
 * for a grace period, in which it could be refreshed into a new session. That
 * includes the newest generation if `session` refreshed it since.
 */
async function revoke(session: PasswordSession, generations: SessionAccount[]) {
  const refreshJwt = session.destroyed ? undefined : session.session.refreshJwt
  await session.logout().catch(() => {})
  await Promise.allSettled(
    generations
      .filter(generation => generation.refreshJwt !== refreshJwt)
      .map(generation =>
        PasswordSession.delete(sessionAccountToSessionData(generation), {
          fetch: networkAwareFetch,
        }),
      ),
  )
}

/**
 * Best-effort server-side sign-out for accounts that were just signed out or
 * removed locally: unregister the device's push token, then revoke each
 * account's session with `deleteSession`.
 *
 * `generations` resolves every generation of an account's tokens, oldest first,
 * once no other session of it has a refresh in flight, so a token is never
 * refreshed twice, nor revoked while a refresh is rotating it. Sign-out starts
 * from the newest, and revokes the older ones, which the server may still
 * accept for a while after they were replaced.
 *
 * Unregistering the push token needs a valid access token, so a single-use
 * session refreshes the stored one if it has expired or is rejected (see
 * {@link createSignOutSession}). Revocation then covers both the token that
 * refresh rotated to and the ones it replaced, so no token is left that could
 * recreate the session. A session the server answered for another account is
 * revoked, but not used to unregister the push token.
 *
 * Nothing here rejects: offline, the local sign-out has already happened and
 * the revocation is simply skipped.
 */
export async function signOutOnServer(
  accounts: SessionAccount[],
  generations: (account: SessionAccount) => Promise<SessionAccount[]>,
) {
  const signedIn = await Promise.all(
    accounts
      .filter(hasSessionTokens)
      .map(account => generations(account).catch(() => [account])),
  )
  const sessions = await Promise.all(
    signedIn.map(async accountGenerations => {
      const account = accountGenerations[accountGenerations.length - 1]
      return {
        account,
        generations: accountGenerations,
        session: await createSignOutSession(account),
      }
    }),
  )
  try {
    await unregisterPushToken(
      sessions
        .filter(
          ({session, account}) =>
            !session.destroyed && session.session.did === account.did,
        )
        .map(({session}) => ({
          client: createLexClient(session),
          service: session.session.service,
          handle: session.session.handle,
        })),
    )
  } finally {
    await Promise.allSettled(
      sessions.map(({session, generations}) => revoke(session, generations)),
    )
  }
}
