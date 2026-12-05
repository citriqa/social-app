import {useCallback} from 'react'
import {type Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  addSavedFeeds,
  type BskyFeedViewPreference,
  dismissNudges,
  getPreferences,
  overwriteSavedFeeds,
  queueNudges,
  removeMutedWord,
  removeMutedWords,
  removeSavedFeeds,
  setActiveProgressGuide,
  setAdultContentEnabled,
  setContentLabelPref,
  setFeedViewPrefs,
  setHidePostViewCounts,
  setIsBetaUser,
  setThreadViewPrefs,
  setVerificationPrefs,
  updateMutedWord,
  updateSavedFeeds,
  upsertMutedWords,
} from '@bsky/sdk'
import {type LabelPreference} from '@bsky/sdk/moderation'
import {
  type QueryKey,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from '@tanstack/react-query'

import {PROD_DEFAULT_FEED} from '#/lib/constants'
import {replaceEqualDeep} from '#/lib/functions'
import {getAge} from '#/lib/strings/time'
import {GCTIME, STALE} from '#/state/queries'
import {
  DEFAULT_HOME_FEED_PREFS,
  DEFAULT_LOGGED_OUT_PREFERENCES,
  DEFAULT_THREAD_VIEW_PREFS,
} from '#/state/queries/preferences/const'
import {
  type ThreadViewPreferences,
  type UsePreferencesQueryResponse,
} from '#/state/queries/preferences/types'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {createQueryKey, createViewerQueryKey} from '#/state/queries/util'
import {
  type AccountClients,
  useAppviewClient,
  useChatClient,
  useGetAccountClients,
  usePdsClient,
} from '#/state/session'
import {applyLabelersToClient, saveLabelers} from '#/state/session/moderation'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {useAgeAssurance} from '#/ageAssurance'
import {applyAgeAssuranceToModerationPrefs} from '#/ageAssurance/util'
import {useAnalytics} from '#/analytics'
import {app} from '#/lexicons'

export * from '#/state/queries/preferences/const'
export * from '#/state/queries/preferences/moderation'
export * from '#/state/queries/preferences/types'

export const preferencesQueryKey = createQueryKey(
  'getPreferences',
  {},
  {persistedVersion: 1},
)

/**
 * Fetch an account's preferences through its own clients. Like every
 * preferences fetch, it applies the account's labeler subscriptions to those
 * clients and caches them for the account's next session.
 */
async function fetchPreferences({
  did,
  pdsClient,
  appviewClient,
  chatClient,
}: AccountClients): Promise<UsePreferencesQueryResponse> {
  const res = await pdsClient.call(getPreferences)

  const labelerDids = res.moderationPrefs.labelers.map(l => l.did)

  // save to local storage to ensure there are labels on initial requests
  saveLabelers(did, labelerDids)

  /*
   * `BskyAgent.getPreferences` used to call `configureLabelers` itself,
   * so subscribing to a labeler took effect on the very next appview
   * read. The sdk action has no such side effect, so apply the
   * subscriptions here - without this, subscribing to or unsubscribing
   * from a labeler would not affect server-attached labels until the
   * session bundle was rebuilt.
   *
   * The subscriptions go on both services that hydrate moderated content.
   * The Bluesky moderation DID is dropped so the globally redacted
   * authority is not also listed unredacted.
   */
  applyLabelersToClient(appviewClient, labelerDids)
  applyLabelersToClient(chatClient, labelerDids)

  /*
   * `BskyPreferences` is now the sdk's own type, so the assembled
   * response types structurally with no cast at this seam.
   */
  const preferences: UsePreferencesQueryResponse = {
    ...res,
    savedFeeds: res.savedFeeds.filter(f => f.type !== 'unknown'),
    /**
     * Special preference, only used for following feed, previously
     * called `home`
     */
    feedViewPrefs: {
      ...DEFAULT_HOME_FEED_PREFS,
      ...(res.feedViewPrefs.home || {}),
    },
    threadViewPrefs: {
      ...DEFAULT_THREAD_VIEW_PREFS,
      ...(res.threadViewPrefs ?? {}),
    },
    userAge: res.birthDate ? getAge(res.birthDate) : undefined,
  }
  return preferences
}

/**
 * What every preferences query shares, the current account's and another
 * account's alike. Only the current account's is persisted.
 */
const sharedPreferencesQueryOptions = {
  staleTime: STALE.SECONDS.FIFTEEN,
  structuralSharing: replaceEqualDeep,
  refetchOnWindowFocus: true,
  gcTime: GCTIME.INFINITY,
} as const

/**
 * Query options for the current account's preferences, read through its
 * session, or the logged-out defaults without one. The moderation prefs are
 * as stored: {@link usePreferencesQuery} applies age assurance on top.
 */
export function preferencesQueryOptions({
  pdsClient,
  appviewClient,
  chatClient,
}: {
  pdsClient: Client
  appviewClient: Client
  chatClient: Client
}) {
  return queryOptions<
    UsePreferencesQueryResponse,
    Error,
    UsePreferencesQueryResponse,
    QueryKey
  >({
    ...sharedPreferencesQueryOptions,
    queryKey: preferencesQueryKey,
    queryFn: async () =>
      pdsClient.did
        ? fetchPreferences({
            did: pdsClient.did,
            pdsClient,
            appviewClient,
            chatClient,
          })
        : DEFAULT_LOGGED_OUT_PREFERENCES,
  })
}

/** {@link preferencesQueryOptions} with the current session's clients. */
export function useCurrentPreferencesQueryOptions() {
  const pdsClient = usePdsClient()
  const appviewClient = useAppviewClient()
  const chatClient = useChatClient()
  return preferencesQueryOptions({pdsClient, appviewClient, chatClient})
}

const accountPreferencesQueryKeyRoot = 'accountPreferences'
export const createAccountPreferencesQueryKey = (accountDid: DidString) =>
  createViewerQueryKey(accountPreferencesQueryKeyRoot, {viewer: accountDid})

/**
 * Query options for the preferences of a signed-in account other than the
 * current one, read through its own session (see `getOtherAccountDid`). As
 * {@link preferencesQueryOptions}, but not persisted.
 */
export function accountPreferencesQueryOptions({
  accountDid,
  getAccountClients,
}: {
  accountDid: DidString
  getAccountClients: GetAccountClients
}) {
  return queryOptions<
    UsePreferencesQueryResponse,
    Error,
    UsePreferencesQueryResponse,
    QueryKey
  >({
    ...sharedPreferencesQueryOptions,
    queryKey: createAccountPreferencesQueryKey(accountDid),
    queryFn: async () => fetchPreferences(await getAccountClients(accountDid)),
  })
}

/**
 * A signed-in account's preferences. For the current account, its moderation
 * prefs are as its age assurance allows them; for another, they are left as
 * stored: age assurance is applied where the account's own is known, see
 * `useModerationOptsForAccount`.
 */
export function usePreferencesQuery({
  accountDid,
}: {
  /**
   * The account to read as; the current one when undefined. See
   * `getOtherAccountDid`.
   */
  accountDid?: DidString
} = {}) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const getAccountClients = useGetAccountClients()
  const currentOptions = useCurrentPreferencesQueryOptions()
  const aa = useAgeAssurance()

  const options: UseQueryOptions<
    UsePreferencesQueryResponse,
    Error,
    UsePreferencesQueryResponse,
    QueryKey
  > = otherAccountDid
    ? accountPreferencesQueryOptions({
        accountDid: otherAccountDid,
        getAccountClients,
      })
    : currentOptions
  const query = useQuery({
    ...options,
    select: useCallback(
      (data: UsePreferencesQueryResponse) => {
        if (otherAccountDid) {
          return data
        }
        /**
         * Prefs are all downstream of age assurance now. For logged-out
         * users, we override moderation prefs based on AA state.
         */
        const moderationPrefs = applyAgeAssuranceToModerationPrefs(
          data.moderationPrefs,
          aa,
        )
        return moderationPrefs === data.moderationPrefs
          ? data
          : {...data, moderationPrefs}
      },
      [aa, otherAccountDid],
    ),
  })

  if (query.data?.birthDate) {
    /**
     * The persisted query cache stores dates as strings, but our code expects a `Date`.
     */
    query.data.birthDate = new Date(query.data.birthDate)
  }

  return query
}

export function useClearPreferencesMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async () => {
      await client.call(app.bsky.actor.putPreferences, {preferences: []})
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function usePreferencesSetContentLabelMutation() {
  const ax = useAnalytics()
  const client = usePdsClient()
  const queryClient = useQueryClient()

  return useMutation<
    void,
    unknown,
    {label: string; visibility: LabelPreference; labelerDid: string | undefined}
  >({
    mutationFn: async ({label, visibility, labelerDid}) => {
      await client.call(setContentLabelPref, {
        key: label,
        value: visibility,
        labelerDid: labelerDid as DidString | undefined,
      })
      ax.metric('moderation:changeLabelPreference', {preference: visibility})
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetContentLabelMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async ({
      label,
      visibility,
      labelerDid,
    }: {
      label: string
      visibility: LabelPreference
      labelerDid?: string
    }) => {
      await client.call(setContentLabelPref, {
        key: label,
        value: visibility,
        labelerDid: labelerDid as DidString | undefined,
      })
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function usePreferencesSetAdultContentMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, {enabled: boolean}>({
    mutationFn: async ({enabled}) => {
      await client.call(setAdultContentEnabled, enabled)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetFeedViewPreferencesMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, Partial<BskyFeedViewPreference>>({
    mutationFn: async prefs => {
      /*
       * special handling here, merged into `feedViewPrefs` above, since
       * following was previously called `home`
       */
      await client.call(setFeedViewPrefs, {feed: 'home', ...prefs})
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetThreadViewPreferencesMutation({
  onSuccess,
  onError,
}: {
  onSuccess?: (data: void, variables: Partial<ThreadViewPreferences>) => void
  onError?: (error: unknown) => void
}) {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, Partial<ThreadViewPreferences>>({
    mutationFn: async prefs => {
      await client.call(setThreadViewPrefs, prefs)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
    onSuccess,
    onError,
  })
}

export function useOverwriteSavedFeedsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, app.bsky.actor.defs.SavedFeed[]>({
    mutationFn: async savedFeeds => {
      await client.call(overwriteSavedFeeds, savedFeeds)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useAddSavedFeedsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<
    void,
    unknown,
    Pick<app.bsky.actor.defs.SavedFeed, 'type' | 'value' | 'pinned'>[]
  >({
    mutationFn: async savedFeeds => {
      await client.call(addSavedFeeds, savedFeeds)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useRemoveFeedMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, Pick<app.bsky.actor.defs.SavedFeed, 'id'>>({
    mutationFn: async savedFeed => {
      await client.call(removeSavedFeeds, [savedFeed.id])
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useReplaceForYouWithDiscoverFeedMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async ({
      forYouFeedConfig,
      discoverFeedConfig,
    }: {
      forYouFeedConfig: app.bsky.actor.defs.SavedFeed | undefined
      discoverFeedConfig: app.bsky.actor.defs.SavedFeed | undefined
    }) => {
      if (forYouFeedConfig) {
        await client.call(removeSavedFeeds, [forYouFeedConfig.id])
      }
      if (!discoverFeedConfig) {
        await client.call(addSavedFeeds, [
          {
            type: 'feed',
            value: PROD_DEFAULT_FEED('whats-hot'),
            pinned: true,
          },
        ])
      } else {
        await client.call(updateSavedFeeds, [
          {
            ...discoverFeedConfig,
            pinned: true,
          },
        ])
      }
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useUpdateSavedFeedsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, app.bsky.actor.defs.SavedFeed[]>({
    mutationFn: async feeds => {
      await client.call(updateSavedFeeds, feeds)

      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useUpsertMutedWordsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (mutedWords: app.bsky.actor.defs.MutedWord[]) => {
      await client.call(upsertMutedWords, mutedWords)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useUpdateMutedWordMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (mutedWord: app.bsky.actor.defs.MutedWord) => {
      await client.call(updateMutedWord, mutedWord)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useRemoveMutedWordMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (mutedWord: app.bsky.actor.defs.MutedWord) => {
      await client.call(removeMutedWord, mutedWord)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useRemoveMutedWordsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (mutedWords: app.bsky.actor.defs.MutedWord[]) => {
      await client.call(removeMutedWords, mutedWords)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useQueueNudgesMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (nudges: string | string[]) => {
      await client.call(queueNudges, Array.isArray(nudges) ? nudges : [nudges])
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useDismissNudgesMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (nudges: string | string[]) => {
      await client.call(
        dismissNudges,
        Array.isArray(nudges) ? nudges : [nudges],
      )
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetActiveProgressGuideMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (
      guide: app.bsky.actor.defs.BskyAppProgressGuide | undefined,
    ) => {
      await client.call(setActiveProgressGuide, guide)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetIsBetaUserMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (isBetaUser: boolean) => {
      await client.call(setIsBetaUser, isBetaUser)
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useSetHidePostViewCountsMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    mutationFn: async (hidePostViewCounts: boolean) => {
      await client.call(setHidePostViewCounts, hidePostViewCounts)
      await queryClient.invalidateQueries({queryKey: preferencesQueryKey})
    },
  })
}

export function useSetVerificationPrefsMutation() {
  const ax = useAnalytics()
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation<void, unknown, app.bsky.actor.defs.VerificationPrefs>({
    mutationFn: async prefs => {
      await client.call(setVerificationPrefs, prefs)
      if (prefs.hideBadges) {
        ax.metric('verification:settings:hideBadges', {})
      } else {
        ax.metric('verification:settings:unHideBadges', {})
      }
      // triggers a refetch
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}
