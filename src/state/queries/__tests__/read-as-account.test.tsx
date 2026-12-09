import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react-native'

import {useJoinLinkPreviewsQuery} from '#/state/queries/join-links'
import {
  RQKEY as MY_LISTS_RQKEY,
  useMyListsQuery,
} from '#/state/queries/my-lists'
import {
  removeResolveLinkQueries,
  RQKEY_LINK,
  useResolveLinkQuery,
} from '#/state/queries/resolve-link'

/*
 * Reading as an account (see `getOtherAccountDid`): the current account,
 * named or not, reads its own query exactly as without an account; another
 * account reads an account-scoped one through its own session.
 */

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

const mockCall = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
const mockGetAccountClients = jest.fn((did: DidString) => {
  const client = {did, call: mockCall[did]}
  return Promise.resolve({
    did,
    appviewClient: client,
    chatClient: client,
    pdsClient: client,
  })
})
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({did: ALICE, call: mockCall[ALICE]}),
  useChatClient: () => ({did: ALICE, call: mockCall[ALICE]}),
  useGetAccountClients: () => mockGetAccountClients,
}))
jest.mock('#/lib/api/resolve', () => ({
  // Only bsky.app links are read per account here.
  resolvesSameForEveryAccount: (url: string) => !url.includes('bsky.app'),
  resolveLink: ({appviewClient}: {appviewClient: {did: string}}) =>
    Promise.resolve({type: 'record', resolvedBy: appviewClient.did}),
}))
jest.mock('#/logger', () => ({logger: {error: jest.fn()}}))

function setup() {
  for (const call of Object.values(mockCall)) {
    call
      .mockReset()
      .mockResolvedValue({lists: [], joinLinkPreviews: [], cursor: undefined})
  }
  mockGetAccountClients.mockClear()
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const keys = () =>
    queryClient
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey)
  return {queryClient, wrapper, keys}
}

const asCurrentAccount = [
  ['unnamed', undefined],
  ['named', ALICE],
] as const

describe('useMyListsQuery', () => {
  it.each(asCurrentAccount)(
    'reads the current account’s, %s, as without an account',
    async (_, accountDid) => {
      const {wrapper, keys} = setup()
      const {result} = renderHook(
        () => useMyListsQuery('curate', {accountDid}),
        {wrapper},
      )
      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(keys()).toEqual([MY_LISTS_RQKEY('curate')])
      expect(mockGetAccountClients).not.toHaveBeenCalled()
      expect(mockCall[ALICE]).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({actor: ALICE}),
      )
    },
  )

  it('reads another account’s through its own session', async () => {
    const {wrapper, keys} = setup()
    const {result} = renderHook(
      () => useMyListsQuery('curate', {accountDid: BOB}),
      {wrapper},
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(keys()).toEqual([
      ['account-my-lists', {filter: 'curate', viewer: BOB}, {}],
    ])
    expect(mockCall[ALICE]).not.toHaveBeenCalled()
    expect(mockCall[BOB]).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({actor: BOB}),
    )
  })
})

describe('useResolveLinkQuery', () => {
  const POST_URL = 'https://bsky.app/profile/did:plc:author/post/1'
  const WEB_URL = 'https://example.com/page'

  it.each(asCurrentAccount)(
    'resolves as the current account, %s, as without an account',
    async (_, accountDid) => {
      const {wrapper, keys} = setup()
      const {result} = renderHook(
        () => useResolveLinkQuery(POST_URL, {accountDid}),
        {wrapper},
      )
      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(result.current.data).toMatchObject({resolvedBy: ALICE})
      expect(keys()).toEqual([RQKEY_LINK(POST_URL)])
    },
  )

  it('resolves as another account through its own session', async () => {
    const {wrapper, keys} = setup()
    const {result} = renderHook(
      () => useResolveLinkQuery(POST_URL, {accountDid: BOB}),
      {wrapper},
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(result.current.data).toMatchObject({resolvedBy: BOB})
    expect(keys()).toEqual([
      ['account-resolve-link', {url: POST_URL, viewer: BOB}, {}],
    ])
  })

  it('shares a plain web page between accounts', async () => {
    const {wrapper, keys} = setup()
    const {result} = renderHook(
      () => useResolveLinkQuery(WEB_URL, {accountDid: BOB}),
      {wrapper},
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(keys()).toEqual([RQKEY_LINK(WEB_URL)])
  })

  it('removes every account’s resolved links together', async () => {
    const {queryClient, wrapper, keys} = setup()
    const {result, unmount} = renderHook(
      () => [
        useResolveLinkQuery(POST_URL),
        useResolveLinkQuery(POST_URL, {accountDid: BOB}),
      ],
      {wrapper},
    )
    await waitFor(() =>
      expect(result.current.every(query => query.isSuccess)).toBe(true),
    )
    unmount()

    removeResolveLinkQueries(queryClient)

    expect(keys()).toEqual([])
  })
})

describe('useJoinLinkPreviewsQuery', () => {
  it.each(asCurrentAccount)(
    'reads the current account’s, %s, as without an account',
    async (_, accountDid) => {
      const {wrapper, keys} = setup()
      const {result} = renderHook(
        () =>
          useJoinLinkPreviewsQuery({
            codes: ['abc'],
            hasSession: true,
            accountDid,
          }),
        {wrapper},
      )
      await waitFor(() => expect(result.current.isSuccess).toBe(true))

      expect(keys()).toEqual([
        [
          'join-link-preview',
          {codes: ['abc'], hasSession: true},
          {persistedVersion: 1},
        ],
      ])
      expect(mockGetAccountClients).not.toHaveBeenCalled()
    },
  )

  it('reads another account’s through its own session', async () => {
    const {wrapper, keys} = setup()
    const {result} = renderHook(
      () =>
        useJoinLinkPreviewsQuery({
          codes: ['abc'],
          hasSession: true,
          accountDid: BOB,
        }),
      {wrapper},
    )
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(keys()).toEqual([
      ['account-join-link-preview', {codes: ['abc'], viewer: BOB}, {}],
    ])
    expect(mockCall[ALICE]).not.toHaveBeenCalled()
    expect(mockCall[BOB]).toHaveBeenCalledTimes(1)
  })
})
