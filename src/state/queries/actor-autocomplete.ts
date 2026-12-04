import {useCallback} from 'react'
import {moderateProfile, type ModerationOpts} from '@bsky/sdk/moderation'
import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query'

import {isJustAMute, moduiContainsHideableOffense} from '#/lib/moderation'
import {logger} from '#/logger'
import {STALE} from '#/state/queries'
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
/*
 * Results carry the viewer's relationship to each account, so another signed-in
 * account's searches are cached separately.
 */
export const RQKEY = (prefix: string, accountDid?: string) =>
  accountDid ? [RQKEY_ROOT, prefix, accountDid] : [RQKEY_ROOT, prefix]

/**
 * Searches as the given account when it is not the current one. Moderation
 * comes from `useModerationOpts`, which the composer overrides with the
 * posting account's settings.
 */
function useSearchActorsTypeahead(accountDid: string | undefined) {
  const {currentAccount} = useSession()
  const currentClient = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  const otherDid =
    accountDid && accountDid !== currentAccount?.did ? accountDid : undefined
  return {
    otherDid,
    search: async (q: string, limit: number) => {
      const client = otherDid
        ? (await getAccountClients(otherDid)).appviewClient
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
    /** Search as this signed-in account rather than the current one. */
    accountDid?: string
  } = {},
) {
  const moderationOpts = useModerationOpts()
  const {otherDid, search} = useSearchActorsTypeahead(accountDid)

  prefix = prefix.toLowerCase().trim()
  if (prefix.endsWith('.')) {
    // Going from "foo" to "foo." should not clear matches.
    prefix = prefix.slice(0, -1)
  }

  return useQuery<app.bsky.actor.defs.ProfileViewBasic[]>({
    staleTime: STALE.MINUTES.ONE,
    queryKey: RQKEY(prefix || '', otherDid),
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
export function useActorAutocompleteFn({
  accountDid,
}: {
  /** Search as this signed-in account rather than the current one. */
  accountDid?: string
} = {}) {
  const queryClient = useQueryClient()
  const moderationOpts = useModerationOpts()
  const {otherDid, search} = useSearchActorsTypeahead(accountDid)

  return useCallback(
    async ({query: rawQuery, limit = 8}: {query: string; limit?: number}) => {
      const query = rawQuery.toLowerCase()
      let res
      if (query) {
        try {
          res = await queryClient.fetchQuery({
            staleTime: STALE.MINUTES.ONE,
            queryKey: RQKEY(query || '', otherDid),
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
    [queryClient, moderationOpts, otherDid, search],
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
