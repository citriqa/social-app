import {createContext, useContext, useMemo} from 'react'

import {BSKY_SERVICE} from '#/lib/constants'
import {getHostnameFromUrl} from '#/lib/strings/url-helpers'
import {STALE} from '#/state/queries'
import {useProfileQuery} from '#/state/queries/profile'
import {useCheckEmailConfirmed} from '#/state/service-config'
import {type SessionAccount, useSession} from '#/state/session'

type EmailVerificationContext = {
  needsEmailVerification: boolean
}

const EmailVerificationContext = createContext<EmailVerificationContext | null>(
  null,
)
EmailVerificationContext.displayName = 'EmailVerificationContext'

export function Provider({children}: {children: React.ReactNode}) {
  const {currentAccount} = useSession()

  const {data: profile} = useProfileQuery({
    did: currentAccount?.did,
    staleTime: STALE.INFINITY,
  })

  const checkEmailConfirmed = useCheckEmailConfirmed()

  const needsEmailVerification = accountNeedsEmailVerification({
    account: currentAccount,
    accountCreatedAt: profile?.createdAt,
    checkEmailConfirmed,
  })

  const value = useMemo(
    () => ({needsEmailVerification}),
    [needsEmailVerification],
  )

  return (
    <EmailVerificationContext.Provider value={value}>
      {children}
    </EmailVerificationContext.Provider>
  )
}
Provider.displayName = 'EmailVerificationProvider'

/**
 * Whether an account may have to verify its email before it can post, judged
 * without its creation date. Accounts on other hosts are exempt, and so is
 * every account where the service does not require it.
 */
export function mayNeedEmailVerification({
  account,
  checkEmailConfirmed,
}: {
  account: SessionAccount | undefined
  /** Whether the service requires a confirmed email at all. */
  checkEmailConfirmed: boolean
}) {
  const isSelfHost =
    account &&
    getHostnameFromUrl(account.service) !== getHostnameFromUrl(BSKY_SERVICE)
  return !isSelfHost && checkEmailConfirmed && !account?.emailConfirmed
}

/**
 * Whether an account has to verify its email before it can post: only those
 * that {@link mayNeedEmailVerification} and were created since the
 * requirement do.
 */
export function accountNeedsEmailVerification({
  account,
  accountCreatedAt,
  checkEmailConfirmed,
}: {
  account: SessionAccount | undefined
  /** From the account's profile; unknown counts as not new enough. */
  accountCreatedAt: string | undefined
  checkEmailConfirmed: boolean
}) {
  // Date set for 11 AM PST on the 18th of November
  const isNewEnough =
    !!accountCreatedAt &&
    Date.parse(accountCreatedAt) >= Date.parse('2024-11-18T19:00:00.000Z')
  return mayNeedEmailVerification({account, checkEmailConfirmed}) && isNewEnough
}

export function useEmail() {
  const ctx = useContext(EmailVerificationContext)
  if (!ctx) {
    throw new Error('useEmail must be used within a EmailVerificationProvider')
  }
  return ctx
}
