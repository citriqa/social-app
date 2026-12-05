import {useMemo} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  interpretLabelValueDefinitions,
  type ModerationOpts,
} from '@bsky/sdk/moderation'

import {isNonConfigurableModerationAuthority} from '#/state/session/additional-moderation-authorities'
import {type app} from '#/lexicons'
import {useLabelersDetailedInfoQuery} from '../labeler'
import {useAccountPreferencesQuery, usePreferencesQuery} from './index'

/**
 * The labelers whose labels apply to an account: the app's own, then the
 * account's subscriptions.
 */
export function useMyLabelersQuery({
  excludeNonConfigurableLabelers = false,
  accountDid,
}: {
  excludeNonConfigurableLabelers?: boolean
  /** Another signed-in account to read the subscriptions of. */
  accountDid?: DidString
} = {}) {
  const currentPrefs = usePreferencesQuery()
  const accountPrefs = useAccountPreferencesQuery({accountDid})
  const prefs = accountDid ? accountPrefs : currentPrefs
  let dids = Array.from(
    new Set(
      (Client.appLabelers as readonly string[]).concat(
        prefs.data?.moderationPrefs.labelers.map(l => l.did) || [],
      ),
    ),
  )
  if (excludeNonConfigurableLabelers) {
    dids = dids.filter(did => !isNonConfigurableModerationAuthority(did))
  }
  const labelers = useLabelersDetailedInfoQuery({dids})
  const isLoading = prefs.isLoading || labelers.isLoading
  const error = prefs.error || labelers.error
  return useMemo(() => {
    return {
      isLoading,
      error,
      data: labelers.data,
      refetch: labelers.refetch,
    }
  }, [labelers, isLoading, error])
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
