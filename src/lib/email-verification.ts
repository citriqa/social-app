import {BSKY_SERVICE} from '#/lib/constants'
import {getHostnameFromUrl} from '#/lib/strings/url-helpers'
import {type SessionAccount} from '#/state/session/types'

/**
 * Whether an account has to verify its email before it may post. Accounts on
 * other hosts and those created before the requirement are exempt.
 */
export function accountNeedsEmailVerification({
  account,
  accountCreatedAt,
  checkEmailConfirmed,
}: {
  account: SessionAccount | undefined
  /** From the account's profile; unknown counts as not new enough. */
  accountCreatedAt: string | undefined
  /** Whether the service enforces email confirmation at all. */
  checkEmailConfirmed: boolean
}) {
  // Date set for 11 AM PST on the 18th of November
  const isNewEnough =
    !!accountCreatedAt &&
    Date.parse(accountCreatedAt) >= Date.parse('2024-11-18T19:00:00.000Z')

  const isSelfHost =
    account &&
    getHostnameFromUrl(account.service) !== getHostnameFromUrl(BSKY_SERVICE)

  return (
    !isSelfHost &&
    checkEmailConfirmed &&
    !account?.emailConfirmed &&
    isNewEnough
  )
}
