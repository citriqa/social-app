import {useState} from 'react'

import {type ActorAutocompleteFn} from '#/state/queries/actor-autocomplete'
import {type app} from '#/lexicons'

/** How many suggestions the mention popup shows. */
export const MAX_SUGGESTIONS = 8

type Suggestion = app.bsky.actor.defs.ProfileViewBasic

/**
 * The suggestions a mention popup shows: those the editor last handed it, or,
 * once `refresh` is called, those of a new search for the same query. The
 * editor only searches again on the next keystroke, so when the account the
 * suggestions are read as changes, `refresh` replaces the previous account's
 * suggestions, showing none until the new ones arrive. Suggestions the editor
 * hands over afterwards take over again.
 */
export function useRefreshableSuggestions({
  items,
  query,
  autocomplete,
}: {
  items: Suggestion[]
  query: string
  autocomplete: ActorAutocompleteFn
}): {
  /** Undefined while a refresh is loading. */
  suggestions: Suggestion[] | undefined
  refresh: () => void
} {
  const [refreshed, setRefreshed] = useState<{
    /** The editor's suggestions this refresh replaces. */
    replaces: Suggestion[]
    suggestions: Suggestion[] | undefined
  }>()

  const refresh = () => {
    const pending = {replaces: items, suggestions: undefined}
    setRefreshed(pending)
    void autocomplete({query}).then(
      next =>
        setRefreshed(current =>
          current === pending
            ? {replaces: items, suggestions: next.slice(0, MAX_SUGGESTIONS)}
            : current,
        ),
      () =>
        setRefreshed(current =>
          current === pending ? {replaces: items, suggestions: []} : current,
        ),
    )
  }

  return {
    suggestions:
      refreshed && refreshed.replaces === items ? refreshed.suggestions : items,
    refresh,
  }
}
