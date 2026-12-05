import {type DidString} from '@atproto/syntax'
import {setPostInteractionSettings} from '@bsky/sdk'
import {useMutation, useQueryClient} from '@tanstack/react-query'

import {type Loadable, loadableFromQuery} from '#/lib/loadable'
import {
  accountPreferencesQueryOptions,
  createAccountPreferencesQueryKey,
  preferencesQueryKey,
  useAccountPreferencesQuery,
  usePreferencesQuery,
} from '#/state/queries/preferences'
import {useGetAccountClients, usePdsClient, useSession} from '#/state/session'
import {type app} from '#/lexicons'

/**
 * A signed-in account's default post interaction settings: the current
 * account's from its preferences, another account's through its own session.
 */
export function usePostInteractionSettingsQuery({
  accountDid,
}: {
  accountDid: DidString | undefined
}): Loadable<app.bsky.actor.defs.PostInteractionSettingsPref> {
  const {currentAccount} = useSession()
  const otherDid = accountDid !== currentAccount?.did ? accountDid : undefined
  const currentQuery = usePreferencesQuery()
  const otherQuery = useAccountPreferencesQuery({accountDid: otherDid})
  const preferences = loadableFromQuery(otherDid ? otherQuery : currentQuery)
  return preferences.status === 'ready'
    ? {status: 'ready', value: preferences.value.postInteractionSettings}
    : preferences
}

/**
 * Returns a function that loads a signed-in account's default post
 * interaction settings, from cache when fresh.
 */
export function useFetchPostInteractionSettings() {
  const qc = useQueryClient()
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const {data: currentPreferences} = usePreferencesQuery()
  return async (
    accountDid: DidString,
  ): Promise<app.bsky.actor.defs.PostInteractionSettingsPref> => {
    if (accountDid === currentAccount?.did && currentPreferences) {
      return currentPreferences.postInteractionSettings
    }
    // Also covers the current account while its preferences are loading.
    const preferences = await qc.fetchQuery(
      accountPreferencesQueryOptions(getAccountClients, accountDid),
    )
    return preferences.postInteractionSettings
  }
}

export function usePostInteractionSettingsMutation({
  accountDid,
  onError,
  onSettled,
}: {
  /** The signed-in account whose defaults to change; the current one when unset. */
  accountDid?: DidString
  onError?: (error: Error) => void
  onSettled?: () => void
} = {}) {
  const qc = useQueryClient()
  const currentClient = usePdsClient()
  const getAccountClients = useGetAccountClients()
  return useMutation({
    async mutationFn(props: app.bsky.actor.defs.PostInteractionSettingsPref) {
      const client = accountDid
        ? (await getAccountClients(accountDid)).pdsClient
        : currentClient
      await client.call(setPostInteractionSettings, props)
    },
    async onSuccess() {
      await Promise.all([
        qc.invalidateQueries({
          queryKey: preferencesQueryKey,
        }),
        accountDid
          ? qc.invalidateQueries({
              queryKey: createAccountPreferencesQueryKey(accountDid),
            })
          : undefined,
      ])
    },
    onError,
    onSettled,
  })
}
