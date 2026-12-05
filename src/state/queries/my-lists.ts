import {type Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {type QueryClient, useQuery} from '@tanstack/react-query'

import {accumulate} from '#/lib/async/accumulate'
import {STALE} from '#/state/queries'
import {createViewerQueryKey} from '#/state/queries/util'
import {
  useAppviewClient,
  useGetAccountClients,
  useSession,
} from '#/state/session'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {app} from '#/lexicons'

export type MyListsFilter =
  'all' | 'curate' | 'mod' | 'all-including-subscribed'

const RQKEY_ROOT = 'my-lists'
export const RQKEY = (filter: MyListsFilter) => [RQKEY_ROOT, filter]

const accountMyListsQueryKeyRoot = 'account-my-lists'

/** A signed-in account's own lists, and those it mutes or blocks. */
export function useMyListsQuery(
  filter: MyListsFilter,
  {
    accountDid,
  }: {
    /**
     * The account to read as; the current one when undefined. See
     * `getOtherAccountDid`.
     */
    accountDid?: DidString
  } = {},
) {
  const {currentAccount} = useSession()
  const otherAccountDid = useOtherAccountDid(accountDid)
  const client = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  return useQuery<app.bsky.graph.defs.ListView[]>({
    staleTime: STALE.MINUTES.ONE,
    ...(otherAccountDid
      ? {
          queryKey: createViewerQueryKey(accountMyListsQueryKeyRoot, {
            filter,
            viewer: otherAccountDid,
          }),
          queryFn: async () =>
            fetchMyLists({
              client: (await getAccountClients(otherAccountDid)).appviewClient,
              actor: otherAccountDid,
              filter,
            }),
        }
      : {
          queryKey: RQKEY(filter),
          queryFn: () =>
            fetchMyLists({client, actor: currentAccount!.did, filter}),
          enabled: !!currentAccount,
        }),
  })
}

async function fetchMyLists({
  client,
  actor,
  filter,
}: {
  client: Client
  actor: DidString
  filter: MyListsFilter
}) {
  let lists: app.bsky.graph.defs.ListView[] = []
  const promises = [
    accumulate(cursor =>
      client
        .call(app.bsky.graph.getLists, {
          actor,
          cursor,
          limit: 50,
        })
        .then(data => ({
          cursor: data.cursor,
          items: data.lists,
        })),
    ),
  ]
  if (filter === 'all-including-subscribed' || filter === 'mod') {
    promises.push(
      accumulate(cursor =>
        client
          .call(app.bsky.graph.getListMutes, {
            cursor,
            limit: 50,
          })
          .then(data => ({
            cursor: data.cursor,
            items: data.lists,
          })),
      ),
    )
    promises.push(
      accumulate(cursor =>
        client
          .call(app.bsky.graph.getListBlocks, {
            cursor,
            limit: 50,
          })
          .then(data => ({
            cursor: data.cursor,
            items: data.lists,
          })),
      ),
    )
  }
  const resultset = await Promise.all(promises)
  for (const res of resultset) {
    for (let list of res) {
      if (
        filter === 'curate' &&
        list.purpose !== 'app.bsky.graph.defs#curatelist'
      ) {
        continue
      }
      if (filter === 'mod' && list.purpose !== 'app.bsky.graph.defs#modlist') {
        continue
      }
      if (!lists.find(l => l.uri === list.uri)) {
        lists.push(list)
      }
    }
  }
  return lists
}

export function invalidate(qc: QueryClient, filter?: MyListsFilter) {
  if (filter) {
    qc.invalidateQueries({queryKey: RQKEY(filter)})
  } else {
    qc.invalidateQueries({queryKey: [RQKEY_ROOT]})
  }
}
