import {type DidString} from '@atproto/syntax'
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  useQuery,
  type UseQueryOptions,
} from '@tanstack/react-query'

import {
  type LinkResolvers,
  type ResolvedLink,
  resolveGif,
  resolveLink,
  resolvesSameForEveryAccount,
} from '#/lib/api/resolve'
import {STALE} from '#/state/queries/index'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {createViewerQueryKey} from '#/state/queries/util'
import {
  useAppviewClient,
  useChatClient,
  useGetAccountClients,
  useSession,
} from '#/state/session'
import {getOtherAccountDid} from '#/state/session/other-account'
import {type Gif} from '#/features/gifPicker/types'

export const RQKEY_LINK_ROOT = 'resolve-link'
export const RQKEY_LINK = (url: string) => [RQKEY_LINK_ROOT, url]

const accountResolveLinkQueryKeyRoot = 'account-resolve-link'

export const RQKEY_GIF_ROOT = 'resolve-gif'
export const RQKEY_GIF = (url: string) => [RQKEY_GIF_ROOT, url]

/**
 * A resolved link carries the reader's own view of what it points at, such as
 * whether they may quote a post, so another account's is cached as its own.
 * Plain web pages resolve the same for everyone, so theirs is shared with the
 * current account's.
 */
function createResolveLinkQueryKey(
  url: string,
  /** See `getOtherAccountDid`. */
  otherAccountDid: DidString | undefined,
) {
  return otherAccountDid && !resolvesSameForEveryAccount(url)
    ? createViewerQueryKey(accountResolveLinkQueryKeyRoot, {
        url,
        viewer: otherAccountDid,
      })
    : RQKEY_LINK(url)
}

/**
 * Query options for resolving a link through a signed-in account's clients:
 * the current account's, unless `otherAccountDid` names the account they
 * belong to (see `getOtherAccountDid`).
 */
export function resolveLinkQueryOptions({
  url,
  clients,
  otherAccountDid,
}: {
  url: string
  clients: LinkResolvers
  otherAccountDid?: DidString
}) {
  return queryOptions<ResolvedLink, Error, ResolvedLink, QueryKey>({
    staleTime: STALE.HOURS.ONE,
    queryKey: createResolveLinkQueryKey(url, otherAccountDid),
    queryFn: () => resolveLink(clients, url),
  })
}

/**
 * {@link resolveLinkQueryOptions} for a signed-in account other than the
 * current one, through its own session (see `getOtherAccountDid`).
 */
export function accountResolveLinkQueryOptions({
  url,
  accountDid,
  getAccountClients,
}: {
  url: string
  accountDid: DidString
  getAccountClients: GetAccountClients
}) {
  return queryOptions<ResolvedLink, Error, ResolvedLink, QueryKey>({
    staleTime: STALE.HOURS.ONE,
    queryKey: createResolveLinkQueryKey(url, accountDid),
    queryFn: async () => resolveLink(await getAccountClients(accountDid), url),
  })
}

/**
 * Returns a function giving the query options for resolving a link as a
 * signed-in account.
 */
export function useResolveLinkQueryOptions() {
  const {currentAccount} = useSession()
  const appviewClient = useAppviewClient()
  const chatClient = useChatClient()
  const getAccountClients = useGetAccountClients()
  return (
    url: string,
    /**
     * The account to resolve as; the current one when undefined. See
     * `getOtherAccountDid`.
     */
    accountDid: DidString | undefined,
  ) => {
    const otherAccountDid = getOtherAccountDid(accountDid, currentAccount?.did)
    return otherAccountDid
      ? accountResolveLinkQueryOptions({
          url,
          accountDid: otherAccountDid,
          getAccountClients,
        })
      : resolveLinkQueryOptions({url, clients: {appviewClient, chatClient}})
  }
}

export function useResolveLinkQuery(
  url: string,
  {
    accountDid,
  }: {
    /**
     * The account to resolve as; the current one when undefined. See
     * `getOtherAccountDid`.
     */
    accountDid?: DidString
  } = {},
) {
  const getOptions = useResolveLinkQueryOptions()
  const options: UseQueryOptions<ResolvedLink, Error, ResolvedLink, QueryKey> =
    getOptions(url, accountDid)
  return useQuery(options)
}
export function fetchResolveLinkQuery(
  queryClient: QueryClient,
  options: Parameters<typeof resolveLinkQueryOptions>[0],
) {
  return queryClient.fetchQuery(resolveLinkQueryOptions(options))
}
/**
 * Removes every resolved link, as any account, such as once the local files
 * their thumbnails point at are gone.
 */
export function removeResolveLinkQueries(queryClient: QueryClient) {
  queryClient.removeQueries({queryKey: [RQKEY_LINK_ROOT]})
  queryClient.removeQueries({queryKey: [accountResolveLinkQueryKeyRoot]})
}
export function precacheResolveLinkQuery(
  queryClient: QueryClient,
  url: string,
  resolvedLink: ResolvedLink,
) {
  queryClient.setQueryData(RQKEY_LINK(url), resolvedLink)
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
