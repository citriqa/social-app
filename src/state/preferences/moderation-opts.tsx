import {createContext, useContext, useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {type ModerationOpts, type ModerationPrefs} from '@bsky/sdk/moderation'
import {skipToken, useQuery} from '@tanstack/react-query'

import {type Loadable} from '#/lib/loadable'
import {useHiddenPosts, useLabelDefinitions} from '#/state/preferences'
import {STALE} from '#/state/queries'
import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {createViewerQueryKey} from '#/state/queries/util'
import {useGetAccountClients, useSession} from '#/state/session'
import {fetchAgeAssuranceForAccount} from '#/ageAssurance/state'
import {applyAgeAssuranceToModerationPrefs} from '#/ageAssurance/util'
import {
  labelDefsOf,
  useAccountPreferencesQuery,
  useMyLabelersQuery,
  usePreferencesQuery,
} from '../queries/preferences'

export const moderationOptsContext = createContext<ModerationOpts | undefined>(
  undefined,
)
moderationOptsContext.displayName = 'ModerationOptsContext'

/**
 * Replaces the viewer's moderation settings for everything below it: in the
 * moderation playground (`DebugMod`), with made-up settings, and in the
 * composer, with those of the account posting. Until they are ready, consumers
 * see no settings, as during the app's own initial load, rather than falling
 * back to the current account's.
 */
export const moderationOptsOverrideContext = createContext<
  Loadable<ModerationOpts> | undefined
>(undefined)
moderationOptsOverrideContext.displayName = 'ModerationOptsOverrideContext'

/**
 * The viewer's moderation settings, or the nearest override. The override is
 * read here rather than in `Provider`, because `Provider` sits at the root,
 * above any override.
 */
export function useModerationOpts() {
  const override = useContext(moderationOptsOverrideContext)
  const moderationOpts = useContext(moderationOptsContext)
  if (override) {
    return override.status === 'ready' ? override.value : undefined
  }
  return moderationOpts
}

export function Provider({children}: React.PropsWithChildren<{}>) {
  const {currentAccount} = useSession()
  const prefs = usePreferencesQuery()
  const {labelDefs} = useLabelDefinitions()
  const hiddenPosts = useHiddenPosts() // TODO move this into pds-stored prefs

  const userDid = currentAccount?.did
  const moderationPrefs = prefs.data?.moderationPrefs
  const value = useMemo<ModerationOpts | undefined>(() => {
    if (!moderationPrefs) {
      return undefined
    }
    return buildModerationOpts({
      userDid,
      moderationPrefs,
      labelDefs,
      hiddenPosts,
    })
  }, [userDid, labelDefs, moderationPrefs, hiddenPosts])

  return (
    <moderationOptsContext.Provider value={value}>
      {children}
    </moderationOptsContext.Provider>
  )
}

/**
 * Moderation settings from an account's moderation prefs, as its age
 * assurance allows them, and the label definitions of its labelers.
 */
function buildModerationOpts({
  userDid,
  moderationPrefs,
  labelDefs,
  hiddenPosts,
}: {
  userDid: DidString | undefined
  moderationPrefs: ModerationPrefs
  labelDefs: ModerationOpts['labelDefs']
  hiddenPosts: string[] | undefined
}): ModerationOpts {
  return {
    userDid,
    prefs: {
      ...moderationPrefs,
      labelers: moderationPrefs.labelers.length
        ? moderationPrefs.labelers
        : Client.appLabelers.map(did => ({
            did,
            labels: DEFAULT_LOGGED_OUT_LABEL_PREFERENCES,
          })),
      /*
       * `hiddenPosts` comes from persisted storage typed as plain `string`,
       * so brand it to the SDK's `AtUriString` slot.
       */
      hiddenPosts: (hiddenPosts ||
        []) as ModerationOpts['prefs']['hiddenPosts'],
    },
    labelDefs,
  }
}

/**
 * Moderation settings as a signed-in account has them, whether or not it is
 * the current one: {@link useModerationOpts} for the current account; for
 * another, the same settings built from that account's own moderation prefs,
 * age assurance, labeler subscriptions and the app's labelers, read through
 * its own session. Hidden posts are kept on the device, so they are shared.
 */
export function useModerationOptsForAccount(
  did: DidString,
): Loadable<ModerationOpts> {
  const {currentAccount} = useSession()
  const otherDid = did !== currentAccount?.did ? did : undefined
  const currentOpts = useModerationOpts()
  const hiddenPosts = useHiddenPosts()
  const getAccountClients = useGetAccountClients()
  const preferences = useAccountPreferencesQuery({accountDid: otherDid})
  const labelers = useMyLabelersQuery({accountDid: otherDid})
  const ageAssurance = useQuery({
    queryKey: createViewerQueryKey('ageAssuranceForAccount', {viewer: did}),
    staleTime: STALE.MINUTES.ONE,
    queryFn: otherDid
      ? async () => {
          const {appviewClient, pdsClient} = await getAccountClients(otherDid)
          return fetchAgeAssuranceForAccount({
            appviewClient,
            accountClient: pdsClient,
          })
        }
      : skipToken,
  })

  if (!otherDid) {
    return currentOpts
      ? {status: 'ready', value: currentOpts}
      : {status: 'loading'}
  }
  const error = preferences.error ?? ageAssurance.error ?? labelers.error
  if (error) {
    return {status: 'error', error}
  }
  if (!preferences.data || !ageAssurance.data || !labelers.data) {
    return {status: 'loading'}
  }
  return {
    status: 'ready',
    value: buildModerationOpts({
      userDid: did,
      moderationPrefs: applyAgeAssuranceToModerationPrefs(
        preferences.data.moderationPrefs,
        ageAssurance.data,
      ),
      labelDefs: labelDefsOf(labelers.data),
      hiddenPosts,
    }),
  }
}
