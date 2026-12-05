import {type PropsWithChildren} from 'react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook} from '@testing-library/react-native'

import {useRemoveSignedOutAccountQueries} from '#/state/queries/signed-out-account-queries'
import {createQueryKey, createViewerQueryKey} from '#/state/queries/util'
import {
  readInteractionAsAccount,
  recordWrittenInteraction,
} from '#/state/queries/written-interactions'

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const CAROL = 'did:plc:carol'

type Account = {did: string; refreshJwt?: string}
let mockAccounts: Account[] = []
let mockCurrentDid = 'did:plc:alice'
jest.mock('#/state/session', () => ({
  useSession: () => ({
    accounts: mockAccounts,
    currentAccount: mockAccounts.find(a => a.did === mockCurrentDid),
  }),
  isAccountSignedIn: (account: Account) => !!account.refreshJwt,
}))

function signedIn(did: string): Account {
  return {did, refreshJwt: 'refresh'}
}

function setup() {
  const queryClient = new QueryClient()
  for (const viewer of [ALICE, BOB, CAROL, 'logged-out', 'any'] as const) {
    queryClient.setQueryData(
      createViewerQueryKey('accountProfile', {did: ALICE, viewer}),
      viewer,
    )
    queryClient.setQueryData(
      createViewerQueryKey('labelers-detailed-info', {dids: [], viewer}),
      viewer,
    )
  }
  queryClient.setQueryData(createQueryKey('profile', {did: BOB}), 'profile')
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const hook = renderHook(() => useRemoveSignedOutAccountQueries(), {wrapper})
  const viewers = () =>
    queryClient
      .getQueryCache()
      .getAll()
      .map(query => (query.queryKey[1] as {viewer?: string}).viewer)
  return {...hook, queryClient, viewers}
}

describe('useRemoveSignedOutAccountQueries', () => {
  it('removes the reads of an account once it is removed or signed out', () => {
    mockAccounts = [signedIn(ALICE), signedIn(BOB), signedIn(CAROL)]
    const {rerender, viewers} = setup()
    expect(new Set(viewers())).toEqual(
      new Set([ALICE, BOB, CAROL, 'logged-out', 'any', undefined]),
    )

    // Bob is removed, Carol is signed out (here or in another tab).
    mockAccounts = [signedIn(ALICE), {did: CAROL}]
    rerender({})
    expect(new Set(viewers())).toEqual(
      new Set([ALICE, 'logged-out', 'any', undefined]),
    )
    expect(viewers().filter(v => v === ALICE)).toHaveLength(2)
  })

  it('keeps the current account’s reads', () => {
    mockAccounts = [{did: ALICE}]
    const {viewers} = setup()
    expect(viewers()).toContain(ALICE)
    expect(viewers()).not.toContain(BOB)
  })
})

describe('written interactions', () => {
  const POST_URI = 'at://did:plc:author/app.bsky.feed.post/1'
  const LIKE = 'at://did:plc:bob/app.bsky.feed.like/1' as const

  /** Records that Bob liked the post, which the appview has yet to show. */
  function recordBobsLike() {
    recordWrittenInteraction({
      accountDid: BOB,
      kind: 'like',
      postUri: POST_URI,
      viewer: {},
      state: {active: true, record: LIKE},
    })
  }

  beforeEach(() => {
    mockCurrentDid = ALICE
  })

  const isLikedAsBob = () =>
    readInteractionAsAccount({
      accountDid: BOB,
      kind: 'like',
      postUri: POST_URI,
      viewer: {},
    }).active

  it('forgets what was written as an account once it signs out', () => {
    mockAccounts = [signedIn(ALICE), signedIn(BOB)]
    recordBobsLike()
    const {rerender} = setup()

    mockAccounts = [signedIn(ALICE), {did: BOB}]
    rerender({})

    expect(isLikedAsBob()).toBe(false)
  })

  it('forgets what was written as an account once it becomes current', () => {
    mockAccounts = [signedIn(BOB)]
    recordBobsLike()
    // Its own interactions now come from post shadows.
    mockCurrentDid = BOB
    setup()

    expect(isLikedAsBob()).toBe(false)
  })
})
