import {type QueryClient, queryOptions, useQuery} from '@tanstack/react-query'

import {
  type LinkResolvers,
  type ResolvedLink,
  resolveGif,
  resolveLink,
  resolvesSameForEveryAccount,
} from '#/lib/api/resolve'
import {STALE} from '#/state/queries/index'
import {
  useAppviewClient,
  useChatClient,
  useGetAccountClients,
} from '#/state/session'
import {type Gif} from '#/features/gifPicker/types'

export const RQKEY_LINK_ROOT = 'resolve-link'
/*
 * Links whose resolution carries the viewer's own state, such as whether they
 * may quote a post, are cached per viewer. Plain web pages are shared.
 */
export const RQKEY_LINK = (url: string, viewerDid: string | undefined) => [
  RQKEY_LINK_ROOT,
  url,
  resolvesSameForEveryAccount(url) ? null : (viewerDid ?? null),
]

export const RQKEY_GIF_ROOT = 'resolve-gif'
export const RQKEY_GIF = (url: string) => [RQKEY_GIF_ROOT, url]

export function resolveLinkQueryOptions(clients: LinkResolvers, url: string) {
  return queryOptions({
    staleTime: STALE.HOURS.ONE,
    queryKey: RQKEY_LINK(url, clients.appviewClient.did),
    queryFn: () => resolveLink(clients, url),
  })
}

/** Resolves a link as a given signed-in account, through its own session. */
export function accountResolveLinkQueryOptions(
  getAccountClients: ReturnType<typeof useGetAccountClients>,
  accountDid: string,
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
    /** Resolve as this signed-in account rather than the current one. */
    accountDid?: string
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
  /** The account whose view of the link `resolvedLink` is. */
  viewerDid: string | undefined,
  resolvedLink: ResolvedLink,
) {
  queryClient.setQueryData(RQKEY_LINK(url, viewerDid), resolvedLink)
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
