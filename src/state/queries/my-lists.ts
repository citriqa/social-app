import {type DidString} from '@atproto/syntax'
import {type QueryClient, useQuery} from '@tanstack/react-query'

import {accumulate} from '#/lib/async/accumulate'
import {STALE} from '#/state/queries'
import {createViewerQueryKey, type QueryViewer} from '#/state/queries/util'
import {
  useAppviewClient,
  useGetAccountClients,
  useSession,
} from '#/state/session'
import {app} from '#/lexicons'

export type MyListsFilter =
  'all' | 'curate' | 'mod' | 'all-including-subscribed'

const RQKEY_ROOT = 'my-lists'
export const RQKEY = (filter: MyListsFilter, viewer: QueryViewer) =>
  createViewerQueryKey(RQKEY_ROOT, {filter, viewer})

export function useMyListsQuery(
  filter: MyListsFilter,
  {
    accountDid,
  }: {
    /** The signed-in account whose lists to load; the current one when unset. */
    accountDid?: DidString
  } = {},
) {
  const {currentAccount} = useSession()
  const currentClient = useAppviewClient()
  const getAccountClients = useGetAccountClients()
  const actor = accountDid ?? currentAccount?.did
  return useQuery<app.bsky.graph.defs.ListView[]>({
    staleTime: STALE.MINUTES.ONE,
    queryKey: RQKEY(filter, actor ?? 'logged-out'),
    async queryFn() {
      const client = accountDid
        ? (await getAccountClients(accountDid)).appviewClient
        : currentClient
      let lists: app.bsky.graph.defs.ListView[] = []
      const promises = [
        accumulate(cursor =>
          client
            .call(app.bsky.graph.getLists, {
              actor: actor!,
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
          if (
            filter === 'mod' &&
            list.purpose !== 'app.bsky.graph.defs#modlist'
          ) {
            continue
          }
          if (!lists.find(l => l.uri === list.uri)) {
            lists.push(list)
          }
        }
      }
      return lists
    },
    enabled: !!actor,
  })
}

export function invalidate(qc: QueryClient, filter?: MyListsFilter) {
  if (filter) {
    // Every reader's lists for this filter.
    qc.invalidateQueries({queryKey: [RQKEY_ROOT, {filter}]})
  } else {
    qc.invalidateQueries({queryKey: [RQKEY_ROOT]})
  }
}
