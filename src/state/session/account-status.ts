import {type SessionAccount} from './types'

/** Why an account cannot act for another account's session. */
export type AccountStatusBlock = 'takendown' | 'deactivated' | 'signup-queued'

/**
 * Why an account's stored status keeps it from using the app, if it does:
 * while the account is current, the shell shows only a screen about that,
 * where it can appeal, reactivate or check its place in the signup queue. An
 * account kept out this way must not post or interact from another account's
 * session either.
 */
export function getAccountStatusBlock(
  account: Pick<SessionAccount, 'status' | 'signupQueued'>,
): AccountStatusBlock | undefined {
  switch (account.status) {
    case 'takendown':
    case 'deactivated':
      return account.status
    default:
      return account.signupQueued ? 'signup-queued' : undefined
  }
}
