import {type DidString} from '@atproto/syntax'
import {type QueryClient, queryOptions, useQuery} from '@tanstack/react-query'

import {
  type LinkResolvers,
  type ResolvedLink,
  resolveGif,
  resolveLink,
  resolvesSameForEveryAccount,
} from '#/lib/api/resolve'
import {STALE} from '#/state/queries/index'
import {createViewerQueryKey, type QueryViewer} from '#/state/queries/util'
import {
  useAppviewClient,
  useChatClient,
  useGetAccountClients,
} from '#/state/session'
import {type Gif} from '#/features/gifPicker/types'

export const RQKEY_LINK_ROOT = 'resolve-link'
/*
 * A resolved link carries the reader's own view of what it points at, such as
 * whether they may quote a post, so it is cached per reader. Plain web pages
 * resolve the same for everyone and are shared.
 */
export const RQKEY_LINK = (url: string, viewer: QueryViewer) =>
  createViewerQueryKey(RQKEY_LINK_ROOT, {
    url,
    viewer: resolvesSameForEveryAccount(url) ? 'any' : viewer,
  })

export const RQKEY_GIF_ROOT = 'resolve-gif'
export const RQKEY_GIF = (url: string) => [RQKEY_GIF_ROOT, url]

export function resolveLinkQueryOptions(clients: LinkResolvers, url: string) {
  return queryOptions({
    staleTime: STALE.HOURS.ONE,
    queryKey: RQKEY_LINK(url, clients.appviewClient.did ?? 'logged-out'),
    queryFn: () => resolveLink(clients, url),
  })
}

/**
 * {@link resolveLinkQueryOptions} as a signed-in account, current or not,
 * through its own session.
 */
export function accountResolveLinkQueryOptions(
  getAccountClients: ReturnType<typeof useGetAccountClients>,
  accountDid: DidString,
  url: string,
) {
  return queryOptions({
    staleTime: STALE.HOURS.ONE,
    queryKey: RQKEY_LINK(url, accountDid),
    queryFn: async () => resolveLink(await getAccountClients(accountDid), url),
  })
}

export function useResolveLinkQuery(
  url: string,
  {
    accountDid,
  }: {
    /** Resolve as this signed-in account; the current one when unset. */
    accountDid?: DidString
  } = {},
) {
  const appviewClient = useAppviewClient()
  const chatClient = useChatClient()
  const getAccountClients = useGetAccountClients()
  return useQuery(
    accountDid
      ? accountResolveLinkQueryOptions(getAccountClients, accountDid, url)
      : resolveLinkQueryOptions({appviewClient, chatClient}, url),
  )
}
export function fetchResolveLinkQuery(
  queryClient: QueryClient,
  clients: LinkResolvers,
  url: string,
) {
  return queryClient.fetchQuery(resolveLinkQueryOptions(clients, url))
}
export function precacheResolveLinkQuery(
  queryClient: QueryClient,
  url: string,
  /** Whose view of the link `resolvedLink` is. */
  viewer: QueryViewer,
  resolvedLink: ResolvedLink,
) {
  queryClient.setQueryData(RQKEY_LINK(url, viewer), resolvedLink)
}

/*
 * GIF resolution is pure metadata work on a URL the picker already returned -
 * it makes no atproto request - so it takes no client.
 */
export function useResolveGifQuery(gif: Gif) {
  return useQuery({
    staleTime: STALE.HOURS.ONE,
    queryKey: RQKEY_GIF(gif.url),
    queryFn: async () => {
      return await resolveGif(gif)
    },
  })
}
export function fetchResolveGifQuery(queryClient: QueryClient, gif: Gif) {
  return queryClient.fetchQuery({
    staleTime: STALE.HOURS.ONE,
    queryKey: RQKEY_GIF(gif.url),
    queryFn: async () => {
      return await resolveGif(gif)
    },
  })
}
