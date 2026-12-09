import {useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  interpretLabelValueDefinitions,
  type ModerationOpts,
  type ModerationPrefs,
} from '@bsky/sdk/moderation'

import {isNonConfigurableModerationAuthority} from '#/state/session/additional-moderation-authorities'
import {type app} from '#/lexicons'
import {useLabelersDetailedInfoQuery} from '../labeler'
import {usePreferencesQuery} from './index'

/**
 * The labelers whose labels apply to an account: the app's own, then the
 * account's subscriptions.
 */
export function useMyLabelersQuery({
  excludeNonConfigurableLabelers = false,
  accountDid,
}: {
  excludeNonConfigurableLabelers?: boolean
  /**
   * The account to read as; the current one when undefined. See
   * `getOtherAccountDid`.
   */
  accountDid?: DidString
} = {}) {
  const prefs = usePreferencesQuery({accountDid})
  let dids = getMyLabelerDids(prefs.data?.moderationPrefs)
  if (excludeNonConfigurableLabelers) {
    dids = dids.filter(did => !isNonConfigurableModerationAuthority(did))
  }
  const labelers = useLabelersDetailedInfoQuery({dids, accountDid})
  const isLoading = prefs.isLoading || labelers.isLoading
  const isFetching = prefs.isFetching || labelers.isFetching
  const error = prefs.error || labelers.error
  return useMemo(() => {
    return {
      isLoading,
      isFetching,
      error,
      data: labelers.data,
      refetch: labelers.refetch,
    }
  }, [labelers, isLoading, isFetching, error])
}

/**
 * The labelers whose labels apply to an account with the given moderation
 * prefs: the app's own, then its subscriptions.
 */
export function getMyLabelerDids(
  moderationPrefs: ModerationPrefs | undefined,
): string[] {
  return Array.from(
    new Set(
      (Client.appLabelers as readonly string[]).concat(
        moderationPrefs?.labelers.map(l => l.did) || [],
      ),
    ),
  )
}

export function useLabelDefinitionsQuery() {
  const labelers = useMyLabelersQuery()
  return useMemo(() => {
    return {
      labelDefs: labelDefsOf(labelers.data || []),
      labelers: labelers.data || [],
    }
  }, [labelers])
}

/** The label definitions the given labelers declare, keyed by labeler. */
export function labelDefsOf(
  labelers: app.bsky.labeler.defs.LabelerViewDetailed[],
): NonNullable<ModerationOpts['labelDefs']> {
  return Object.fromEntries(
    labelers.map(labeler => [
      labeler.creator.did,
      interpretLabelValueDefinitions(labeler),
    ]),
  )
}
