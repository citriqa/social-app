import {type DidString} from '@atproto/syntax'
import {setPostInteractionSettings} from '@bsky/sdk'
import {useMutation, useQueryClient} from '@tanstack/react-query'

import {type Loadable, loadableFromQuery} from '#/lib/loadable'
import {
  createAccountPreferencesQueryKey,
  preferencesQueryKey,
  usePreferencesQuery,
} from '#/state/queries/preferences'
import {useGetAccountClients, usePdsClient} from '#/state/session'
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
