import {type DidString} from '@atproto/syntax'
import {setPostInteractionSettings} from '@bsky/sdk'
import {useMutation, useQueryClient} from '@tanstack/react-query'

import {type Loadable, loadableFromQuery} from '#/lib/loadable'
import {
  accountPreferencesQueryOptions,
  createAccountPreferencesQueryKey,
  useAccountPreferencesQuery,
} from '#/state/queries/account-preferences'
import {
  preferencesQueryKey,
  usePreferencesQuery,
} from '#/state/queries/preferences'
import {useGetAccountClients, useSession} from '#/state/session'
import {type app} from '#/lexicons'

/**
 * An account's default post interaction settings: the current account's from
 * its preferences query, another signed-in account's through its own session.
 */
export function usePostInteractionSettingsQuery({
  did,
}: {
  did: DidString | undefined
}): Loadable<app.bsky.actor.defs.PostInteractionSettingsPref> {
  const {currentAccount} = useSession()
  const isCurrentAccount = did === currentAccount?.did
  const currentQuery = usePreferencesQuery()
  const otherQuery = useAccountPreferencesQuery({
    did: isCurrentAccount ? undefined : did,
  })
  const preferences = isCurrentAccount
    ? loadableFromQuery(currentQuery)
    : loadableFromQuery(otherQuery)
  return preferences.status === 'ready'
    ? {status: 'ready', value: preferences.value.postInteractionSettings}
    : preferences
}

/**
 * Returns a function that loads an account's default post interaction
 * settings, from cache when fresh.
 */
export function useFetchPostInteractionSettings() {
  const qc = useQueryClient()
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const {data: currentPreferences} = usePreferencesQuery()
  return async (
    did: DidString,
  ): Promise<app.bsky.actor.defs.PostInteractionSettingsPref> => {
    if (did === currentAccount?.did && currentPreferences) {
      return currentPreferences.postInteractionSettings
    }
    // Also covers the current account while its preferences are loading.
    const preferences = await qc.fetchQuery(
      accountPreferencesQueryOptions(getAccountClients, did),
    )
    return preferences.postInteractionSettings
  }
}

export function usePostInteractionSettingsMutation({
  accountDid,
  onError,
  onSettled,
}: {
  /** Whose defaults to change; the current account when unset. */
  accountDid?: DidString
  onError?: (error: Error) => void
  onSettled?: () => void
} = {}) {
  const qc = useQueryClient()
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const did = accountDid ?? currentAccount?.did
  return useMutation({
    async mutationFn(props: app.bsky.actor.defs.PostInteractionSettingsPref) {
      const {pdsClient} = await getAccountClients(did!)
      await pdsClient.call(setPostInteractionSettings, props)
    },
    async onSuccess() {
      await Promise.all([
        qc.invalidateQueries({queryKey: preferencesQueryKey}),
        did
          ? qc.invalidateQueries({
              queryKey: createAccountPreferencesQueryKey(did),
            })
          : undefined,
      ])
    },
    onError,
    onSettled,
  })
}
