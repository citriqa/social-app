import {type Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {addLabeler, removeLabeler} from '@bsky/sdk'
import {
  type QueryKey,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from '@tanstack/react-query'
import {z} from 'zod'

import {MAX_LABELERS} from '#/lib/constants'
import {GCTIME, STALE} from '#/state/queries'
import {
  preferencesQueryKey,
  usePreferencesQuery,
} from '#/state/queries/preferences'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {createQueryKey, createViewerQueryKey} from '#/state/queries/util'
import {
  useAppviewClient,
  useGetAccountClients,
  usePdsClient,
} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {app} from '#/lexicons'

const labelerInfoQueryKeyRoot = 'labeler-info'
export const labelerInfoQueryKey = (did: string) => [
  labelerInfoQueryKeyRoot,
  did,
]

const labelersInfoQueryKeyRoot = 'labelers-info'
export const labelersInfoQueryKey = (dids: string[]) => [
  labelersInfoQueryKeyRoot,
  dids.slice().sort(),
]

const labelersDetailedInfoQueryKeyRoot = 'labelers-detailed-info'
const createLabelersDetailedInfoQueryKey = (dids: string[]) =>
  createQueryKey(
    labelersDetailedInfoQueryKeyRoot,
    {dids},
    {persistedVersion: 1},
  )

export function useLabelerInfoQuery({
  did,
  enabled,
}: {
  did?: string
  enabled?: boolean
}) {
  const client = useAppviewClient()
  return useQuery({
    enabled: !!did && enabled !== false,
    queryKey: labelerInfoQueryKey(did as string),
    queryFn: async () => {
      const res = await client.call(app.bsky.labeler.getServices, {
        dids: [did! as DidString],
        detailed: true,
      })
      return res.views[0] as app.bsky.labeler.defs.LabelerViewDetailed
    },
  })
}

export function useLabelersInfoQuery({dids}: {dids: string[]}) {
  const client = useAppviewClient()
  return useQuery({
    enabled: !!dids.length,
    queryKey: labelersInfoQueryKey(dids),
    queryFn: async () => {
      const res = await client.call(app.bsky.labeler.getServices, {
        dids: dids as DidString[],
      })
      return res.views as app.bsky.labeler.defs.LabelerView[]
    },
  })
}

/**
 * Query options for detailed views of the given labelers as the current
 * account sees them.
 */
export function labelersDetailedInfoQueryOptions({
  dids,
  client,
}: {
  dids: string[]
  client: Client
}) {
  return queryOptions<
    app.bsky.labeler.defs.LabelerViewDetailed[],
    Error,
    app.bsky.labeler.defs.LabelerViewDetailed[],
    QueryKey
  >({
    queryKey: createLabelersDetailedInfoQueryKey(dids),
    gcTime: GCTIME.INFINITY,
    staleTime: STALE.MINUTES.ONE,
    queryFn: () => fetchLabelersDetailedInfo(client, dids),
  })
}

const accountLabelersDetailedInfoQueryKeyRoot = 'account-labelers-detailed-info'

/**
 * Query options for detailed views of the given labelers as a signed-in
 * account other than the current one sees them, read through its own session
 * (see `getOtherAccountDid`). Not persisted: the set of labelers is that
 * account's subscriptions, which neither the current account's appview
 * session nor its persisted storage should see.
 */
export function accountLabelersDetailedInfoQueryOptions({
  dids,
  accountDid,
  getAccountClients,
}: {
  dids: string[]
  accountDid: DidString
  getAccountClients: GetAccountClients
}) {
  return queryOptions<
    app.bsky.labeler.defs.LabelerViewDetailed[],
    Error,
    app.bsky.labeler.defs.LabelerViewDetailed[],
    QueryKey
  >({
    staleTime: STALE.MINUTES.ONE,
    queryKey: createViewerQueryKey(accountLabelersDetailedInfoQueryKeyRoot, {
      dids,
      viewer: accountDid,
    }),
    queryFn: async () => {
      const {appviewClient} = await getAccountClients(accountDid)
      return fetchLabelersDetailedInfo(appviewClient, dids)
    },
  })
}

/** Detailed views of the given labelers, as a signed-in account sees them. */
export function useLabelersDetailedInfoQuery({
  dids,
  accountDid,
}: {
  dids: string[]
  /**
   * The account to read as; the current one when undefined. See
   * `getOtherAccountDid`.
   */
  accountDid?: DidString
}) {
  const otherAccountDid = useOtherAccountDid(accountDid)
  const client = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  const options: UseQueryOptions<
    app.bsky.labeler.defs.LabelerViewDetailed[],
    Error,
    app.bsky.labeler.defs.LabelerViewDetailed[],
    QueryKey
  > = otherAccountDid
    ? accountLabelersDetailedInfoQueryOptions({
        dids,
        accountDid: otherAccountDid,
        getAccountClients,
      })
    : labelersDetailedInfoQueryOptions({dids, client})
  return useQuery({...options, enabled: !!dids.length})
}

async function fetchLabelersDetailedInfo(client: Client, dids: string[]) {
  const res = await client.call(app.bsky.labeler.getServices, {
    dids: dids as DidString[],
    detailed: true,
  })
  return res.views as app.bsky.labeler.defs.LabelerViewDetailed[]
}

export function useRemoveLabelersMutation() {
  const queryClient = useQueryClient()
  const client = usePdsClient()

  return useMutation({
    async mutationFn({dids}: {dids: string[]}) {
      await Promise.all(
        dids.map(did => client.call(removeLabeler, did as DidString)),
      )
    },
    async onSuccess() {
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}

export function useLabelerSubscriptionMutation() {
  const queryClient = useQueryClient()
  const appviewClient = useAppviewClient()
  const pdsClient = usePdsClient()
  const preferences = usePreferencesQuery()

  return useMutation({
    async mutationFn({did, subscribe}: {did: string; subscribe: boolean}) {
      // TODO
      z.object({
        did: z.string(),
        subscribe: z.boolean(),
      }).parse({did, subscribe})

      /**
       * If a user has invalid/takendown/deactivated labelers, we need to
       * remove them. We don't have a great way to do this atm on the server,
       * so we do it here.
       *
       * We also need to push validation into this method, since we need to
       * check {@link MAX_LABELERS} _after_ we've removed invalid or takendown
       * labelers.
       */
      const labelerDids = (
        preferences.data?.moderationPrefs?.labelers ?? []
      ).map(l => l.did)
      const invalidLabelers: DidString[] = []
      if (labelerDids.length) {
        const profiles = await appviewClient.call(app.bsky.actor.getProfiles, {
          actors: labelerDids,
        })
        if (profiles) {
          for (const labelerDid of labelerDids) {
            const exists = profiles.profiles.find(p => p.did === labelerDid)
            if (exists) {
              // profile came back but it's not a valid labeler
              if (exists.associated && !exists.associated.labeler) {
                invalidLabelers.push(labelerDid)
              }
            } else {
              // no response came back, might be deactivated or takendown
              invalidLabelers.push(labelerDid)
            }
          }
        }
      }
      if (invalidLabelers.length) {
        await Promise.all(
          invalidLabelers.map(labelerDid =>
            pdsClient.call(removeLabeler, labelerDid),
          ),
        )
      }

      if (subscribe) {
        const labelerCount = labelerDids.length - invalidLabelers.length
        if (labelerCount >= MAX_LABELERS) {
          throw new Error('MAX_LABELERS')
        }
        await pdsClient.call(addLabeler, did as DidString)
      } else {
        await pdsClient.call(removeLabeler, did as DidString)
      }
    },
    async onSuccess() {
      await queryClient.invalidateQueries({
        queryKey: preferencesQueryKey,
      })
    },
  })
}
