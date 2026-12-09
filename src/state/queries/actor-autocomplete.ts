import {useCallback} from 'react'
import {type DidString} from '@atproto/syntax'
import {moderateProfile, type ModerationOpts} from '@bsky/sdk/moderation'
import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query'

import {useNonReactiveCallback} from '#/lib/hooks/useNonReactiveCallback'
import {isJustAMute, moduiContainsHideableOffense} from '#/lib/moderation'
import {logger} from '#/logger'
import {STALE} from '#/state/queries'
import {createViewerQueryKey, getQueryViewer} from '#/state/queries/util'
import {useAppviewClient, useGetAccountClients} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {app} from '#/lexicons'
import {
  useModerationOpts,
  useModerationOptsOverride,
} from '../preferences/moderation-opts'
import {DEFAULT_LOGGED_OUT_PREFERENCES} from './preferences'

const DEFAULT_MOD_OPTS = {
  userDid: undefined,
  prefs: DEFAULT_LOGGED_OUT_PREFERENCES.moderationPrefs,
}

const RQKEY_ROOT = 'actor-autocomplete'
export const RQKEY = (prefix: string) => [RQKEY_ROOT, prefix]

// Results carry the reader's relationship to each account found.
const accountActorAutocompleteQueryKeyRoot = 'account-actor-autocomplete'

/**
 * Searches as a signed-in account (see `getOtherAccountDid`). Results are
 * moderated with `useModerationOpts()`.
 */
function useSearchActorsTypeahead(accountDid: DidString | undefined) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const client = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  if (otherAccountDid) {
    return {
      otherAccountDid,
      queryKey: (prefix: string) =>
        createViewerQueryKey(accountActorAutocompleteQueryKeyRoot, {
          prefix,
          viewer: otherAccountDid,
        }),
      search: async (q: string, limit: number) => {
        const {appviewClient} = await getAccountClients(otherAccountDid)
        return appviewClient.call(app.bsky.actor.searchActorsTypeahead, {
          q,
          limit,
        })
      },
    }
  }
  return {
    otherAccountDid,
    queryKey: RQKEY,
    search: (q: string, limit: number) =>
      client.call(app.bsky.actor.searchActorsTypeahead, {q, limit}),
  }
}

export function useActorAutocompleteQuery(
  prefix: string,
  maintainData?: boolean,
  limit?: number,
  {
    accountDid,
  }: {
    /**
     * The account to search as; the current one when undefined. See
     * `getOtherAccountDid`.
     */
    accountDid?: DidString
  } = {},
) {
  const moderationOpts = useSuggestionModerationOpts()
  const {otherAccountDid, queryKey, search} =
    useSearchActorsTypeahead(accountDid)

  prefix = prefix.toLowerCase().trim()
  if (prefix.endsWith('.')) {
    // Going from "foo" to "foo." should not clear matches.
    prefix = prefix.slice(0, -1)
  }

  return useQuery<app.bsky.actor.defs.ProfileViewBasic[]>({
    staleTime: STALE.MINUTES.ONE,
    queryKey: queryKey(prefix || ''),
    async queryFn() {
      const data = prefix ? await search(prefix, limit || 8) : undefined
      return data?.actors || []
    },
    select: useCallback(
      (data: app.bsky.actor.defs.ProfileViewBasic[]) => {
        return moderationOpts
          ? computeSuggestions({q: prefix, searched: data, moderationOpts})
          : []
      },
      [prefix, moderationOpts],
    ),
    /*
     * The previous results stay up while the next search loads, but only for
     * the same reader: another account's carry its viewer state and labels.
     */
    placeholderData: maintainData
      ? (previousData, previousQuery) =>
          previousQuery &&
          getQueryViewer(previousQuery.queryKey) === otherAccountDid
            ? keepPreviousData(previousData)
            : undefined
      : undefined,
  })
}

export type ActorAutocompleteFn = ReturnType<typeof useActorAutocompleteFn>
/**
 * Returns a function searching for accounts to mention. Its identity never
 * changes, and each call searches as the account and moderates with the
 * settings of the latest render: the web composer's editor keeps the function
 * it was created with for its whole life.
 */
export function useActorAutocompleteFn({
  accountDid,
}: {
  /**
   * The account to search as; the current one when undefined. See
   * `getOtherAccountDid`.
   */
  accountDid?: DidString
} = {}) {
  const queryClient = useQueryClient()
  const moderationOpts = useSuggestionModerationOpts()
  const {otherAccountDid, queryKey, search} =
    useSearchActorsTypeahead(accountDid)

  const getLatestOtherAccountDid = useNonReactiveCallback(() => otherAccountDid)
  const autocomplete = useNonReactiveCallback(
    async ({
      query: rawQuery,
      limit = 8,
    }: {
      query: string
      limit?: number
    }): Promise<app.bsky.actor.defs.ProfileViewBasic[]> => {
      if (!moderationOpts) {
        return []
      }
      const query = rawQuery.toLowerCase()
      let res
      if (query) {
        try {
          res = await queryClient.fetchQuery({
            staleTime: STALE.MINUTES.ONE,
            queryKey: queryKey(query || ''),
            queryFn: () => search(query, limit),
          })
        } catch (e) {
          logger.error('useActorSearch: searchActorsTypeahead failed', {
            message: e,
          })
        }
      }

      /*
       * The reader changed while searching: these results are read as the
       * previous one, so search again as the new one.
       */
      if (getLatestOtherAccountDid() !== otherAccountDid) {
        return autocomplete({query: rawQuery, limit})
      }

      return computeSuggestions({
        q: query,
        searched: res?.actors,
        moderationOpts,
      })
    },
  )
  return autocomplete
}

/**
 * The settings suggestions are moderated with. Before the viewer's own are
 * loaded, the logged-out defaults stand in. Under an override that is not
 * ready, such as the composer's for another account, there are none: nothing
 * is suggested until the override's own settings are known.
 */
function useSuggestionModerationOpts(): ModerationOpts | undefined {
  const moderationOpts = useModerationOpts()
  const override = useModerationOptsOverride()
  if (override && override.status !== 'ready') {
    return undefined
  }
  return moderationOpts || DEFAULT_MOD_OPTS
}

function computeSuggestions({
  q,
  searched = [],
  moderationOpts,
}: {
  q?: string
  searched?: app.bsky.actor.defs.ProfileViewBasic[]
  moderationOpts: ModerationOpts
}) {
  let items: app.bsky.actor.defs.ProfileViewBasic[] = []
  for (const item of searched) {
    if (!items.find(item2 => item2.handle === item.handle)) {
      items.push(item)
    }
  }
  return items.filter(profile => {
    const modui = moderateProfile(profile, moderationOpts).ui('profileList')
    const isExactMatch = q && profile.handle.toLowerCase() === q
    return (
      (isExactMatch && !moduiContainsHideableOffense(modui)) ||
      !modui.filter ||
      isJustAMute(modui)
    )
  })
}
