import {type DidString} from '@atproto/syntax'
import {setPostInteractionSettings} from '@bsky/sdk'
import {useMutation, useQueryClient} from '@tanstack/react-query'

import {type Loadable, loadableFromQuery} from '#/lib/loadable'
import {
  accountPreferencesQueryOptions,
  createAccountPreferencesQueryKey,
  preferencesQueryKey,
  useCurrentPreferencesQueryOptions,
  usePreferencesQuery,
} from '#/state/queries/preferences'
import {useGetAccountClients, usePdsClient, useSession} from '#/state/session'
import {getOtherAccountDid} from '#/state/session/other-account'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {type app} from '#/lexicons'

/** A signed-in account's default post interaction settings. */
export function usePostInteractionSettingsQuery({
  accountDid,
}: {
  /**
   * The account to read as; the current one when undefined. See
   * `getOtherAccountDid`.
   */
  accountDid: DidString | undefined
}): Loadable<app.bsky.actor.defs.PostInteractionSettingsPref> {
  const preferences = loadableFromQuery(usePreferencesQuery({accountDid}))
  return preferences.status === 'ready'
    ? {status: 'ready', value: preferences.value.postInteractionSettings}
    : preferences
}

/**
 * Returns a function that loads a signed-in account's default post
 * interaction settings, from cache when fresh, through the same query as
 * {@link usePostInteractionSettingsQuery}. Should reading them fail, cached
 * ones are used, as that query does.
 */
export function useFetchPostInteractionSettings() {
  const qc = useQueryClient()
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const currentOptions = useCurrentPreferencesQueryOptions()
  return async (
    /** The account to read as. See `getOtherAccountDid`. */
    accountDid: DidString,
  ): Promise<app.bsky.actor.defs.PostInteractionSettingsPref> => {
    const otherAccountDid = getOtherAccountDid(accountDid, currentAccount?.did)
    const options = otherAccountDid
      ? accountPreferencesQueryOptions({
          accountDid: otherAccountDid,
          getAccountClients,
        })
      : currentOptions
    let preferences
    try {
      preferences = await qc.fetchQuery(options)
    } catch (e) {
      preferences = qc.getQueryData(options.queryKey)
      if (!preferences) {
        throw e
      }
    }
    return preferences.postInteractionSettings
  }
}

export function usePostInteractionSettingsMutation({
  accountDid,
  onError,
  onSettled,
}: {
  /**
   * The account whose defaults to change; the current one when undefined.
   * See `getOtherAccountDid`.
   */
  accountDid?: DidString
  onError?: (error: Error) => void
  onSettled?: () => void
} = {}) {
  const qc = useQueryClient()
  const otherAccountDid = useOtherAccountDid(accountDid)
  const currentClient = usePdsClient()
  const getAccountClients = useGetAccountClients()
  return useMutation({
    async mutationFn(props: app.bsky.actor.defs.PostInteractionSettingsPref) {
      const client = otherAccountDid
        ? (await getAccountClients(otherAccountDid)).pdsClient
        : currentClient
      await client.call(setPostInteractionSettings, props)
    },
    async onSuccess() {
      await qc.invalidateQueries({
        queryKey: otherAccountDid
          ? createAccountPreferencesQueryKey(otherAccountDid)
          : preferencesQueryKey,
      })
    },
    onError,
    onSettled,
  })
}
