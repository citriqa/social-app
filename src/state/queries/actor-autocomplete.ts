import {useCallback} from 'react'
import {type DidString} from '@atproto/syntax'
import {moderateProfile, type ModerationOpts} from '@bsky/sdk/moderation'
import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query'

import {useNonReactiveCallback} from '#/lib/hooks/useNonReactiveCallback'
import {isJustAMute, moduiContainsHideableOffense} from '#/lib/moderation'
import {logger} from '#/logger'
import {STALE} from '#/state/queries'
import {createViewerQueryKey, type QueryViewer} from '#/state/queries/util'
import {
  useAppviewClient,
  useGetAccountClients,
  useSession,
} from '#/state/session'
import {app} from '#/lexicons'
import {useModerationOpts} from '../preferences/moderation-opts'
import {DEFAULT_LOGGED_OUT_PREFERENCES} from './preferences'

const DEFAULT_MOD_OPTS = {
  userDid: undefined,
  prefs: DEFAULT_LOGGED_OUT_PREFERENCES.moderationPrefs,
}

const RQKEY_ROOT = 'actor-autocomplete'
// Results carry the reader's relationship to each account found.
export const RQKEY = (prefix: string, viewer: QueryViewer) =>
  createViewerQueryKey(RQKEY_ROOT, {prefix, viewer})

/**
 * Searches as a signed-in account, the current one unless `accountDid` names
 * another. Results are moderated with `useModerationOpts()`.
 */
function useSearchActorsTypeahead(accountDid: DidString | undefined) {
  const {currentAccount} = useSession()
  const currentClient = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  const viewer: QueryViewer = accountDid ?? currentAccount?.did ?? 'logged-out'
  return {
    viewer,
    search: async (q: string, limit: number) => {
      const client = accountDid
        ? (await getAccountClients(accountDid)).appviewClient
        : currentClient
      return client.call(app.bsky.actor.searchActorsTypeahead, {q, limit})
    },
  }
}

export function useActorAutocompleteQuery(
  prefix: string,
  maintainData?: boolean,
  limit?: number,
  {
    accountDid,
  }: {
    /** Search as this signed-in account; the current one when unset. */
    accountDid?: DidString
  } = {},
) {
  const moderationOpts = useModerationOpts()
  const {viewer, search} = useSearchActorsTypeahead(accountDid)

  prefix = prefix.toLowerCase().trim()
  if (prefix.endsWith('.')) {
    // Going from "foo" to "foo." should not clear matches.
    prefix = prefix.slice(0, -1)
  }

  return useQuery<app.bsky.actor.defs.ProfileViewBasic[]>({
    staleTime: STALE.MINUTES.ONE,
    queryKey: RQKEY(prefix || '', viewer),
    async queryFn() {
      const data = prefix ? await search(prefix, limit || 8) : undefined
      return data?.actors || []
    },
    select: useCallback(
      (data: app.bsky.actor.defs.ProfileViewBasic[]) => {
        return computeSuggestions({
          q: prefix,
          searched: data,
          moderationOpts: moderationOpts || DEFAULT_MOD_OPTS,
        })
      },
      [prefix, moderationOpts],
    ),
    placeholderData: maintainData ? keepPreviousData : undefined,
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
  /** Search as this signed-in account; the current one when unset. */
  accountDid?: DidString
} = {}) {
  const queryClient = useQueryClient()
  const moderationOpts = useModerationOpts()
  const {viewer, search} = useSearchActorsTypeahead(accountDid)

  return useNonReactiveCallback(
    async ({query: rawQuery, limit = 8}: {query: string; limit?: number}) => {
      const query = rawQuery.toLowerCase()
      let res
      if (query) {
        try {
          res = await queryClient.fetchQuery({
            staleTime: STALE.MINUTES.ONE,
            queryKey: RQKEY(query || '', viewer),
            queryFn: () => search(query, limit),
          })
        } catch (e) {
          logger.error('useActorSearch: searchActorsTypeahead failed', {
            message: e,
          })
        }
      }

      return computeSuggestions({
        q: query,
        searched: res?.actors,
        moderationOpts: moderationOpts || DEFAULT_MOD_OPTS,
      })
    },
  )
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
