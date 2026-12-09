import {createContext, useContext, useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {type ModerationOpts, type ModerationPrefs} from '@bsky/sdk/moderation'
import {type QueryClient, skipToken, useQuery} from '@tanstack/react-query'

import {type Loadable} from '#/lib/loadable'
import {useHiddenPosts, useLabelDefinitions} from '#/state/preferences'
import {accountLabelersDetailedInfoQueryOptions} from '#/state/queries/labeler'
import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {useGetAccountClients, useSession} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {ageAssuranceForAccountQueryOptions} from '#/ageAssurance/state'
import {applyAgeAssuranceToModerationPrefs} from '#/ageAssurance/util'
import {type app} from '#/lexicons'
import {
  accountPreferencesQueryOptions,
  getMyLabelerDids,
  labelDefsOf,
  useMyLabelersQuery,
  usePreferencesQuery,
} from '../queries/preferences'

export const moderationOptsContext = createContext<ModerationOpts | undefined>(
  undefined,
)
moderationOptsContext.displayName = 'ModerationOptsContext'

/**
 * Moderation settings being read asynchronously: a {@link Loadable} whose
 * failed read can be retried, and which, once ready, can name the labelers
 * whose label definitions it holds.
 */
export type ModerationOptsLoadable =
  | Exclude<Loadable<ModerationOpts>, {status: 'error' | 'ready'}>
  | (Extract<Loadable<ModerationOpts>, {status: 'error'}> & {
      retry: () => void
    })
  | (Extract<Loadable<ModerationOpts>, {status: 'ready'}> & {
      /**
       * The labelers whose label definitions `value` holds, for naming them.
       * Unset, `useLabelDefinitions` gives the current account's.
       */
      labelers?: app.bsky.labeler.defs.LabelerViewDetailed[]
    })

/**
 * Replaces the viewer's moderation settings for everything below it: in the
 * moderation playground (`DebugMod`), with made-up settings, and in the
 * composer, with those of the account posting (see
 * `PostingAccountViewProvider`). Until they are ready,
 * {@link useModerationOpts} gives no settings rather than falling back to the
 * current account's, and content that would be moderated with them is held
 * back by `ModerationOptsGate`. If they fail to load, whoever provides them
 * offers the retry, once (the composer's `PostingModerationOptsNotice`).
 */
export const moderationOptsOverrideContext = createContext<
  ModerationOptsLoadable | undefined
>(undefined)
moderationOptsOverrideContext.displayName = 'ModerationOptsOverrideContext'

/**
 * The nearest moderation settings override, if any, in whatever state it is
 * in. Consumers that would otherwise show content unmoderated while
 * {@link useModerationOpts} gives nothing use this to hold it back instead.
 */
export function useModerationOptsOverride() {
  return useContext(moderationOptsOverrideContext)
}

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

/**
 * Whether content moderated with {@link useModerationOpts} can be shown: once
 * the settings are ready, or once an override failed to load, so that the
 * content's `ModerationOptsGate` says why it is hidden. Previews that would
 * otherwise show their content unmoderated wait for this.
 */
export function useIsModerationOptsSettled() {
  const override = useContext(moderationOptsOverrideContext)
  const moderationOpts = useModerationOpts()
  return !!moderationOpts || override?.status === 'error'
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
  /** The account to read as. See `getOtherAccountDid`. */
  did: DidString,
): ModerationOptsLoadable {
  const otherAccountDid = useOtherAccountDid(did)
  const currentOpts = useModerationOpts()
  const hiddenPosts = useHiddenPosts()
  const getAccountClients = useGetAccountClients()
  const preferences = usePreferencesQuery({accountDid: did})
  const labelers = useMyLabelersQuery({accountDid: did})
  const ageAssuranceQuery = ageAssuranceForAccountQueryOptions({
    did,
    getAccountClients,
  })
  const ageAssurance = useQuery({
    ...ageAssuranceQuery,
    // The current account's own age assurance is applied to `currentOpts`.
    queryFn: otherAccountDid ? ageAssuranceQuery.queryFn : skipToken,
  })

  if (!otherAccountDid) {
    return currentOpts
      ? {status: 'ready', value: currentOpts}
      : {status: 'loading'}
  }
  /*
   * A failed read being retried counts as loading, so a retry shows progress
   * rather than the failure it is replacing.
   */
  const failed = [preferences, ageAssurance, labelers].filter(
    query => query.error && !query.isFetching,
  )
  if (failed.length) {
    return {
      status: 'error',
      error: failed[0].error,
      retry: () => {
        for (const query of failed) {
          void query.refetch()
        }
      },
    }
  }
  if (!preferences.data || !ageAssurance.data || !labelers.data) {
    return {status: 'loading'}
  }
  return {
    status: 'ready',
    labelers: labelers.data,
    value: buildAccountModerationOpts({
      did,
      preferences: preferences.data,
      ageAssurance: ageAssurance.data,
      labelers: labelers.data,
      hiddenPosts,
    }),
  }
}

/**
 * {@link useModerationOptsForAccount} for a signed-in account other than the
 * current one, read outside of rendering, such as once an account to act as
 * has been picked. Reads through the same queries, so each is cached for
 * both.
 */
export async function fetchModerationOptsForAccount({
  did,
  queryClient,
  getAccountClients,
  hiddenPosts,
}: {
  did: DidString
  queryClient: QueryClient
  getAccountClients: GetAccountClients
  /** The device's hidden posts, from `useHiddenPosts`. */
  hiddenPosts: string[] | undefined
}): Promise<ModerationOpts> {
  const [preferences, ageAssurance] = await Promise.all([
    queryClient.fetchQuery(
      accountPreferencesQueryOptions({accountDid: did, getAccountClients}),
    ),
    queryClient.fetchQuery(
      ageAssuranceForAccountQueryOptions({did, getAccountClients}),
    ),
  ])
  const labelers = await queryClient.fetchQuery(
    accountLabelersDetailedInfoQueryOptions({
      dids: getMyLabelerDids(preferences.moderationPrefs),
      accountDid: did,
      getAccountClients,
    }),
  )
  return buildAccountModerationOpts({
    did,
    preferences,
    ageAssurance,
    labelers,
    hiddenPosts,
  })
}

/** Moderation settings for another account, from what its session reads. */
function buildAccountModerationOpts({
  did,
  preferences,
  ageAssurance,
  labelers,
  hiddenPosts,
}: {
  did: DidString
  preferences: {moderationPrefs: ModerationPrefs}
  ageAssurance: Parameters<typeof applyAgeAssuranceToModerationPrefs>[1]
  labelers: Parameters<typeof labelDefsOf>[0]
  hiddenPosts: string[] | undefined
}): ModerationOpts {
  return buildModerationOpts({
    userDid: did,
    moderationPrefs: applyAgeAssuranceToModerationPrefs(
      preferences.moderationPrefs,
      ageAssurance,
    ),
    labelDefs: labelDefsOf(labelers),
    hiddenPosts,
  })
}
