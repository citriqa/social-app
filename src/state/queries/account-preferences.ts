import {type DidString} from '@atproto/syntax'
import {getPreferences} from '@bsky/sdk'
import {queryOptions, useQuery} from '@tanstack/react-query'

import {STALE} from '#/state/queries'
import {createViewerQueryKey} from '#/state/queries/util'
import {useGetAccountClients} from '#/state/session'

const accountPreferencesQueryKeyRoot = 'accountPreferences'
export const createAccountPreferencesQueryKey = (did: DidString) =>
  createViewerQueryKey(accountPreferencesQueryKeyRoot, {viewer: did})

/**
 * A signed-in account's preferences, read through its own session.
 *
 * Unlike `usePreferencesQuery`, this has no side effects on the current
 * session: it does not apply labeler subscriptions or cache anything as the
 * current account's. Use it to act as an account other than the current one.
 */
export function accountPreferencesQueryOptions(
  getAccountClients: ReturnType<typeof useGetAccountClients>,
  did: DidString,
) {
  return queryOptions({
    queryKey: createAccountPreferencesQueryKey(did),
    staleTime: STALE.SECONDS.FIFTEEN,
    async queryFn() {
      const {pdsClient} = await getAccountClients(did)
      return pdsClient.call(getPreferences)
    },
  })
}

export function useAccountPreferencesQuery({
  did,
}: {
  did: DidString | undefined
}) {
  const getAccountClients = useGetAccountClients()
  return useQuery({
    ...accountPreferencesQueryOptions(
      getAccountClients,
      did ?? ('' as DidString),
    ),
    enabled: !!did,
  })
}
