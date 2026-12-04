import {createContext, useContext, useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  interpretLabelValueDefinitions,
  type ModerationOpts,
} from '@bsky/sdk/moderation'
import {useQuery} from '@tanstack/react-query'

import {useHiddenPosts, useLabelDefinitions} from '#/state/preferences'
import {STALE} from '#/state/queries'
import {useAccountPreferencesQuery} from '#/state/queries/account-preferences'
import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {createQueryKey} from '#/state/queries/util'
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
 * composer, with the settings of the account posting. `opts` is `undefined`
 * while they load, which consumers treat as they do the app's own initial load
 * rather than falling back to the current account's settings.
 */
export const moderationOptsOverrideContext = createContext<
  {opts: ModerationOpts | undefined} | undefined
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
  return override ? override.opts : moderationOpts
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
 * Moderation settings as another signed-in account would have them: its own
 * moderation preferences, labelers and age assurance, read through its own
 * session. `undefined` while any of those load. For the current account, this
 * is {@link useModerationOpts}.
 */
export function useModerationOptsForAccount(
  did: string | undefined,
): ModerationOpts | undefined {
  const {currentAccount} = useSession()
  const isOtherAccount = !!did && did !== currentAccount?.did
  const currentOpts = useModerationOpts()
  const hiddenPosts = useHiddenPosts()
  const getAccountClients = useGetAccountClients()

  const {data: preferences} = useAccountPreferencesQuery({
    did: isOtherAccount ? did : undefined,
  })
  const {data: ageAssurance} = useQuery({
    queryKey: createQueryKey('ageAssuranceForAccount', {did}),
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
  const labelerDids =
    preferences?.moderationPrefs.labelers.map(labeler => labeler.did) ?? []
  const {data: labelers} = useQuery({
    queryKey: createQueryKey('labelersForAccount', {did, labelerDids}),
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

  if (!isOtherAccount) {
    return currentOpts
  }
  if (!preferences || !ageAssurance || (labelerDids.length > 0 && !labelers)) {
    return undefined
  }
  // The same age assurance gate the current account's preferences go through.
  const isAgeRestricted =
    ageAssurance.state.access !== AgeAssuranceAccess.Full ||
    !!ageAssurance.flags?.adultContentDisabled
  const moderationPrefs = isAgeRestricted
    ? makeAgeRestrictedModerationPrefs(preferences.moderationPrefs)
    : preferences.moderationPrefs
  return {
    userDid: did as DidString,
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
}
