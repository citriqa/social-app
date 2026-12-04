import {createContext, useContext, useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  interpretLabelValueDefinitions,
  type ModerationOpts,
} from '@bsky/sdk/moderation'
import {useQuery} from '@tanstack/react-query'

import {type Loadable} from '#/lib/loadable'
import {useHiddenPosts, useLabelDefinitions} from '#/state/preferences'
import {STALE} from '#/state/queries'
import {useAccountPreferencesQuery} from '#/state/queries/account-preferences'
import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {createViewerQueryKey} from '#/state/queries/util'
import {useGetAccountClients, useSession} from '#/state/session'
import {prefetchAgeAssuranceServerData} from '#/ageAssurance/data'
import {unsafeGetAndComputeAgeAssurance} from '#/ageAssurance/state'
import {AgeAssuranceAccess} from '#/ageAssurance/types'
import {makeAgeRestrictedModerationPrefs} from '#/ageAssurance/util'
import {app} from '#/lexicons'
import {usePreferencesQuery} from '../queries/preferences'

export const moderationOptsContext = createContext<ModerationOpts | undefined>(
  undefined,
)
moderationOptsContext.displayName = 'ModerationOptsContext'

/**
 * Replaces the viewer's moderation settings for everything below it: in the
 * moderation playground (`DebugMod`), with made-up settings, and in the
 * composer, with the settings of the account posting. Until they are ready,
 * consumers see no settings, as during the app's own initial load, rather
 * than falling back to the current account's.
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
  }, [userDid, labelDefs, moderationPrefs, hiddenPosts])

  return (
    <moderationOptsContext.Provider value={value}>
      {children}
    </moderationOptsContext.Provider>
  )
}

/**
 * Moderation settings as a signed-in account would have them. For another
 * account: its own moderation preferences, labelers and age assurance, read
 * through its own session. For the current account: {@link useModerationOpts}.
 */
export function useModerationOptsForAccount(
  did: DidString | undefined,
): Loadable<ModerationOpts> {
  const {currentAccount} = useSession()
  const isOtherAccount = !!did && did !== currentAccount?.did
  const currentOpts = useModerationOpts()
  const hiddenPosts = useHiddenPosts()
  const getAccountClients = useGetAccountClients()

  const preferencesQuery = useAccountPreferencesQuery({
    did: isOtherAccount ? did : undefined,
  })
  const preferences = preferencesQuery.data
  const ageAssuranceQuery = useQuery({
    queryKey: createViewerQueryKey('ageAssuranceForAccount', {
      viewer: did ?? 'logged-out',
    }),
    enabled: isOtherAccount,
    staleTime: STALE.MINUTES.ONE,
    async queryFn() {
      const {appviewClient, pdsClient} = await getAccountClients(did!)
      await prefetchAgeAssuranceServerData({
        appviewClient,
        accountClient: pdsClient,
      })
      return unsafeGetAndComputeAgeAssurance({did: did!})
    },
  })
  const ageAssurance = ageAssuranceQuery.data
  const labelerDids =
    preferences?.moderationPrefs.labelers.map(labeler => labeler.did) ?? []
  const labelersQuery = useQuery({
    queryKey: createViewerQueryKey('labelersForAccount', {
      viewer: did ?? 'logged-out',
      labelerDids,
    }),
    enabled: isOtherAccount && labelerDids.length > 0,
    staleTime: STALE.MINUTES.ONE,
    async queryFn() {
      const {appviewClient} = await getAccountClients(did!)
      const res = await appviewClient.call(app.bsky.labeler.getServices, {
        dids: labelerDids,
        detailed: true,
      })
      return res.views as app.bsky.labeler.defs.LabelerViewDetailed[]
    },
  })
  const labelers = labelersQuery.data

  if (!isOtherAccount) {
    return currentOpts
      ? {status: 'ready', value: currentOpts}
      : {status: 'loading'}
  }
  const failedQuery = [preferencesQuery, ageAssuranceQuery, labelersQuery].find(
    query => query.isError,
  )
  if (failedQuery) {
    return {status: 'error', error: failedQuery.error}
  }
  if (!preferences || !ageAssurance || (labelerDids.length > 0 && !labelers)) {
    return {status: 'loading'}
  }
  // The same age assurance gate the current account's preferences go through.
  const isAgeRestricted =
    ageAssurance.state.access !== AgeAssuranceAccess.Full ||
    !!ageAssurance.flags?.adultContentDisabled
  const moderationPrefs = isAgeRestricted
    ? makeAgeRestrictedModerationPrefs(preferences.moderationPrefs)
    : preferences.moderationPrefs
  const opts: ModerationOpts = {
    userDid: did,
    prefs: {
      ...moderationPrefs,
      labelers: moderationPrefs.labelers.length
        ? moderationPrefs.labelers
        : Client.appLabelers.map(labelerDid => ({
            did: labelerDid,
            labels: DEFAULT_LOGGED_OUT_LABEL_PREFERENCES,
          })),
      hiddenPosts: (hiddenPosts ||
        []) as ModerationOpts['prefs']['hiddenPosts'],
    },
    labelDefs: Object.fromEntries(
      (labelers ?? []).map(labeler => [
        labeler.creator.did,
        interpretLabelValueDefinitions(labeler),
      ]),
    ),
  }
  return {status: 'ready', value: opts}
}
