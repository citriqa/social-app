import {createElement, type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {type ModerationOpts} from '@bsky/sdk/moderation'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook} from '@testing-library/react-native'

import {accountResolveLinkQueryOptions} from '#/state/queries/resolve-link'
import {type SessionAccount} from '#/state/session'
import {type PostDraft} from '#/view/com/composer/state/composer'
import {app, com} from '#/lexicons'
import {getQuoteLinks, usePostingAccount} from './postingAccount'

const alice = {
  did: 'did:plc:alice',
  handle: 'alice.test',
  service: 'https://bsky.social/',
  emailConfirmed: true,
} as SessionAccount
const bob = {
  did: 'did:plc:bob',
  handle: 'bob.test',
  service: 'https://bsky.social/',
  pdsUrl: 'https://pds.example/',
  emailConfirmed: true,
} as SessionAccount
const carol = {
  did: 'did:plc:carol',
  handle: 'carol.test',
  service: 'https://bsky.social/',
  emailConfirmed: false,
} as SessionAccount

const dave = {
  did: 'did:plc:dave',
  handle: 'dave.test',
  service: 'https://bsky.social/',
  emailConfirmed: true,
  status: 'deactivated',
} as SessionAccount
const erin = {
  did: 'did:plc:erin',
  handle: 'erin.test',
  service: 'https://bsky.social/',
  emailConfirmed: true,
  status: 'takendown',
} as SessionAccount
const frank = {
  did: 'did:plc:frank',
  handle: 'frank.test',
  service: 'https://bsky.social/',
  emailConfirmed: true,
  signupQueued: true,
} as SessionAccount

const PARENT_URI = 'at://did:plc:parent/app.bsky.feed.post/1'
const QUOTE_URL = 'https://bsky.app/profile/quoted.test/post/2'
const QUOTE_URI = 'at://did:plc:quoted/app.bsky.feed.post/2'
const SHORT_LINK = 'https://go.bsky.app/abc'

const mockResolveShortLink = jest.fn((_url: string) =>
  Promise.resolve(QUOTE_URL),
)
// Keep native media modules out of link resolution.
jest.mock('#/logger/sentry/lib', () => ({
  Sentry: {startInactiveSpan: jest.fn(), withActiveSpan: jest.fn()},
}))
jest.mock('#/lib/media/manip', () => ({downloadAndResize: jest.fn()}))
jest.mock('#/state/gallery', () => ({createComposerImage: jest.fn()}))
jest.mock('#/lib/link-meta/resolve-short-link', () => ({
  resolveShortLink: (url: string) => mockResolveShortLink(url),
}))

let mockOtherAccounts: SessionAccount[] = [bob, carol, dave, erin, frank]
let mockFeatureEnabled = true
const mockGetProfile = jest.fn((_method: unknown, _params: {actor: string}) =>
  Promise.resolve({createdAt: '2025-01-01T00:00:00.000Z'}),
)
/** The posts each account sees, by URI. */
let mockPostsByReader: Record<string, Record<string, object>> = {}
const mockGetPosts = jest.fn((reader: string, uris: string[]) =>
  Promise.resolve({
    posts: uris.flatMap(uri => {
      const post = mockPostsByReader[reader]?.[uri]
      return post ? [post] : []
    }),
  }),
)
const mockGetAccountClients = jest.fn((did: string) =>
  Promise.resolve({
    did,
    appviewClient: {
      did,
      call: (
        method: unknown,
        params: {actor: string} & {uris: string[]} & {handle: string},
      ) => {
        if (method === app.bsky.feed.getPosts) {
          return mockGetPosts(did, params.uris)
        }
        if (method === com.atproto.identity.resolveHandle) {
          return Promise.resolve({
            did: `did:plc:${params.handle.split('.')[0]}`,
          })
        }
        return mockGetProfile(method, params)
      },
    },
    pdsClient: `pds:${did}`,
    chatClient: `chat:${did}`,
  }),
)

/*
 * The real session module loads native dependencies, so the hook's session
 * surface is stubbed wholesale, including a stand-in for the error class.
 */
jest.mock('#/state/session', () => {
  class SecondaryAccountSignedOutError extends Error {
    name = 'SecondaryAccountSignedOutError'
  }
  return {
    SecondaryAccountSignedOutError,
    useSession: () => ({currentAccount: alice}),
    useOtherSignedInAccounts: () => mockOtherAccounts,
    useGetAccountClients: () => mockGetAccountClients,
  }
})
/*
 * The real post queries load the app's caches; read the post as the account
 * the way `fetchAccountPost` does, through that account's appview client.
 */
jest.mock('#/state/queries/post', () => {
  class PostNotFoundError extends Error {}
  return {
    PostNotFoundError,
    fetchAccountPost: async ({
      uri,
      accountDid,
    }: {
      uri: string
      accountDid: string
    }) => {
      const {posts} = await mockGetPosts(accountDid, [uri])
      if (!posts[0]) {
        throw new PostNotFoundError()
      }
      return posts[0]
    },
  }
})
/** Each account's own moderation settings, by DID. */
let mockModerationOpts: Record<string, ModerationOpts> = {}
jest.mock('#/state/preferences/moderation-opts', () => ({
  fetchModerationOptsForAccount: ({did}: {did: string}) =>
    Promise.resolve(mockModerationOpts[did] ?? mockModerationOptsFor(did)),
}))
jest.mock('#/state/service-config', () => ({
  useCheckEmailConfirmed: () => true,
}))
jest.mock('#/state/queries/profile', () => ({useProfileQuery: jest.fn()}))
const mockAgeAssuranceState = jest.fn((_did: string) => ({
  access: 'full',
}))
jest.mock('#/ageAssurance/state', () => ({
  ageAssuranceForAccountQueryOptions: ({did}: {did: string}) => ({
    queryKey: ['ageAssuranceForAccount', did],
    queryFn: () => Promise.resolve({state: mockAgeAssuranceState(did)}),
  }),
}))
jest.mock('#/analytics', () => ({
  useAnalytics: () => ({
    features: {
      ActAsOtherAccountEnable: 'act_as_other_account:enable',
      enabled: () => mockFeatureEnabled,
    },
  }),
}))

let queryClient: QueryClient

function renderPostingAccount() {
  queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) =>
    createElement(QueryClientProvider, {client: queryClient}, children)
  return renderHook(() => usePostingAccount(), {wrapper})
}

beforeEach(() => {
  mockAgeAssuranceState.mockReset()
  mockAgeAssuranceState.mockImplementation(() => ({access: 'full'}))
  mockOtherAccounts = [bob, carol, dave, erin, frank]
  mockFeatureEnabled = true
  mockGetAccountClients.mockClear()
  mockGetProfile.mockClear()
  mockGetPosts.mockClear()
  mockResolveShortLink.mockClear()
  mockPostsByReader = {}
  mockModerationOpts = {}
})

function mockModerationOptsFor(
  did: string,
  prefs: Partial<ModerationOpts['prefs']> = {},
): ModerationOpts {
  return {
    userDid: did as DidString,
    prefs: {
      adultContentEnabled: true,
      labels: {porn: 'warn'},
      labelers: [],
      mutedWords: [],
      hiddenPosts: [],
      ...prefs,
    },
  }
}

function postView(
  uri: string,
  {
    viewer = {},
    author = {},
    labels = [],
  }: {
    viewer?: {replyDisabled?: boolean; embeddingDisabled?: boolean}
    author?: {blocking?: string; blockedBy?: boolean; blockingByList?: object}
    /** Label values the author applied to the post. */
    labels?: string[]
  } = {},
) {
  return {
    uri,
    cid: 'cid',
    author: {did: 'did:plc:x', handle: 'x.test', viewer: author},
    record: {
      $type: 'app.bsky.feed.post',
      text: 'spoilers',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    indexedAt: '2026-01-01T00:00:00.000Z',
    labels: labels.map(val => ({
      src: 'did:plc:x',
      uri,
      val,
      cts: '2026-01-01T00:00:00.000Z',
    })),
    viewer,
  }
}

describe('usePostingAccount', () => {
  it('publishes as the current account by default', async () => {
    const {result} = renderPostingAccount()

    expect(result.current.did).toBe(alice.did)
    await expect(result.current.getClients()).resolves.toMatchObject({
      pdsClient: `pds:${alice.did}`,
      dispatchUrl: alice.service,
    })
  })

  it('offers no choice without another signed-in account', () => {
    mockOtherAccounts = []
    const {result} = renderPostingAccount()

    expect(result.current.canChoose).toBe(false)
  })

  it('offers no choice while the feature is off', () => {
    mockFeatureEnabled = false
    const {result} = renderPostingAccount()

    expect(result.current.canChoose).toBe(false)
  })

  it('resolves the selected account and its upload audience', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(bob)).resolves.toBe('selected')
    })

    expect(result.current.did).toBe(bob.did)
    expect(result.current.account).toBe(bob)
    await expect(result.current.getClients()).resolves.toMatchObject({
      pdsClient: `pds:${bob.did}`,
      dispatchUrl: 'https://pds.example/',
    })
  })

  it('refuses an account that still has to verify its email', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).resolves.toBe(
        'needs-email-verification',
      )
    })

    expect(result.current.did).toBe(alice.did)
    // Read as the account being checked.
    expect(mockGetAccountClients).toHaveBeenCalledWith(carol.did)
    expect(mockGetProfile).toHaveBeenCalledWith(expect.anything(), {
      actor: carol.did,
    })
  })

  it('accepts an unverified account created before the requirement', async () => {
    mockGetProfile.mockResolvedValueOnce({
      createdAt: '2024-01-01T00:00:00.000Z',
    })
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).resolves.toBe('selected')
    })

    expect(result.current.did).toBe(carol.did)
  })

  it('selects nothing when the check cannot be made', async () => {
    mockGetProfile.mockRejectedValueOnce(new Error('offline'))
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).rejects.toThrow('offline')
    })

    expect(result.current.did).toBe(alice.did)
  })

  it('keeps the account when it becomes locked while the selection is checked', async () => {
    let locked = false
    mockGetProfile.mockImplementationOnce(() => {
      // Something tied to the account, like a video, is added meanwhile.
      locked = true
      return Promise.resolve({createdAt: '2024-01-01T00:00:00.000Z'})
    })
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(
        result.current.select(carol, {isLocked: () => locked}),
      ).resolves.toBe('locked')
    })

    expect(result.current.did).toBe(alice.did)
  })

  it('refuses to change a locked account, including back to the current one', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })
    await act(async () => {
      await expect(
        result.current.select(alice, {isLocked: () => true}),
      ).resolves.toBe('locked')
    })

    expect(result.current.did).toBe(bob.did)
  })

  it('accepts the account already selected while locked', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(
        result.current.select(alice, {isLocked: () => true}),
      ).resolves.toBe('selected')
    })

    expect(result.current.did).toBe(alice.did)
  })

  it('goes back to the current account on reset', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })
    act(() => result.current.reset())

    expect(result.current.did).toBe(alice.did)
  })

  it('resolves an explicitly named account regardless of the selection', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })

    await expect(result.current.getClients(alice.did)).resolves.toMatchObject({
      pdsClient: `pds:${alice.did}`,
      dispatchUrl: alice.service,
    })
  })

  it('fails rather than falling back when the selected account signs out', async () => {
    const {result, rerender} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })
    mockOtherAccounts = [carol]
    rerender({})

    expect(result.current.did).toBe(bob.did)
    expect(result.current.account).toBeUndefined()
    await expect(result.current.getClients()).rejects.toMatchObject({
      name: 'SecondaryAccountSignedOutError',
    })
    expect(mockGetAccountClients).not.toHaveBeenCalled()
  })

  it('acts as a new selection before it renders', async () => {
    const {result} = renderPostingAccount()
    const captured = result.current

    await act(async () => {
      await captured.select(bob)
      // Not rendered yet: what a picker callback could run in between.
      expect(captured.getLatestDid()).toBe(bob.did)
    })
    expect(captured.did).toBe(alice.did)

    act(() => {
      captured.reset()
      expect(captured.getLatestDid()).toBe(alice.did)
    })
  })

  it('refuses an account age assurance keeps from using the app', async () => {
    mockAgeAssuranceState.mockReturnValue({access: 'none'})
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(bob)).resolves.toEqual({
        ageAssuranceBlock: 'no-access',
      })
    })

    expect(result.current.did).toBe(alice.did)
    expect(mockAgeAssuranceState).toHaveBeenCalledWith(bob.did)
    await expect(result.current.getAgeAssuranceBlock(bob.did)).resolves.toBe(
      'no-access',
    )
  })

  it('never checks the current account’s age assurance', async () => {
    mockAgeAssuranceState.mockReturnValue({access: 'none'})
    const {result} = renderPostingAccount()

    await expect(
      result.current.getAgeAssuranceBlock(alice.did),
    ).resolves.toBeUndefined()
    expect(mockAgeAssuranceState).not.toHaveBeenCalled()
  })

  it.each([
    ['deactivated', dave],
    ['takendown', erin],
    ['signup-queued', frank],
  ] as const)(
    'refuses a %s account without reading as it',
    async (block, account) => {
      const {result} = renderPostingAccount()

      await act(async () => {
        await expect(result.current.select(account)).resolves.toEqual({
          accountStatusBlock: block,
        })
      })

      expect(result.current.did).toBe(alice.did)
      expect(mockGetAccountClients).not.toHaveBeenCalled()
      expect(mockAgeAssuranceState).not.toHaveBeenCalled()
      await expect(
        result.current.getClients(account.did),
      ).rejects.toMatchObject({name: 'PostingAccountStatusError', block})
    },
  )

  describe('replies and quotes', () => {
    const interactions = {replyTo: PARENT_URI, quoteLinks: [QUOTE_URL]}

    async function select(account: SessionAccount) {
      const {result} = renderPostingAccount()
      let outcome: unknown
      await act(async () => {
        outcome = await result.current.select(account, {interactions})
      })
      return {outcome, did: result.current.did}
    }

    beforeEach(() => {
      mockPostsByReader = {
        [bob.did]: {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI),
        },
      }
    })

    it('selects an account that can reply and quote, checking as it', async () => {
      await expect(select(bob)).resolves.toEqual({
        outcome: 'selected',
        did: bob.did,
      })
      expect(mockGetPosts).toHaveBeenCalledWith(bob.did, [PARENT_URI])
      expect(mockGetPosts).toHaveBeenCalledWith(bob.did, [QUOTE_URI])
    })

    it.each([
      ['cannot see the parent', {}, 'reply-not-visible'],
      [
        'is excluded by the reply settings',
        {[PARENT_URI]: postView(PARENT_URI, {viewer: {replyDisabled: true}})},
        'reply-not-allowed',
      ],
      [
        'blocks the parent’s author',
        {
          [PARENT_URI]: postView(PARENT_URI, {
            author: {blocking: 'at://block'},
          }),
        },
        'reply-not-allowed',
      ],
      [
        'is blocked by the parent’s author',
        {[PARENT_URI]: postView(PARENT_URI, {author: {blockedBy: true}})},
        'reply-not-allowed',
      ],
      [
        'cannot see the quoted post',
        {[PARENT_URI]: postView(PARENT_URI)},
        'quote-not-visible',
      ],
      [
        'may not quote it',
        {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI, {
            viewer: {embeddingDisabled: true},
          }),
        },
        'quote-not-allowed',
      ],
      [
        'is blocked by the quoted author',
        {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI, {author: {blockedBy: true}}),
        },
        'quote-not-allowed',
      ],
      [
        'blocks the quoted author',
        {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI, {author: {blocking: 'at://block'}}),
        },
        'quote-not-allowed',
      ],
      [
        'blocks the quoted author through a list',
        {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI, {author: {blockingByList: {}}}),
        },
        'quote-not-allowed',
      ],
    ] as const)(
      'refuses an account that %s',
      async (_, posts, interactionBlock) => {
        mockPostsByReader = {[bob.did]: posts}
        await expect(select(bob)).resolves.toEqual({
          outcome: {interactionBlock},
          did: alice.did,
        })
      },
    )

    it.each([
      [
        'the post being replied to',
        {
          [PARENT_URI]: postView(PARENT_URI, {labels: ['porn']}),
          [QUOTE_URI]: postView(QUOTE_URI),
        },
        'reply-hidden-by-moderation',
      ],
      [
        'the quoted post',
        {
          [PARENT_URI]: postView(PARENT_URI),
          [QUOTE_URI]: postView(QUOTE_URI, {labels: ['porn']}),
        },
        'quote-hidden-by-moderation',
      ],
    ] as const)(
      'refuses an account whose own moderation hides %s for good',
      async (_, posts, interactionBlock) => {
        mockPostsByReader = {[bob.did]: posts}
        // As for an account age assurance restricts.
        mockModerationOpts = {
          [bob.did]: mockModerationOptsFor(bob.did, {
            adultContentEnabled: false,
          }),
        }
        await expect(select(bob)).resolves.toEqual({
          outcome: {interactionBlock},
          did: alice.did,
        })
      },
    )

    it('selects an account whose moderation only warns about or mutes a word in the posts', async () => {
      mockPostsByReader = {
        [bob.did]: {
          [PARENT_URI]: postView(PARENT_URI, {labels: ['porn']}),
          [QUOTE_URI]: postView(QUOTE_URI),
        },
      }
      mockModerationOpts = {
        [bob.did]: mockModerationOptsFor(bob.did, {
          mutedWords: [{value: 'spoilers', targets: ['content']}],
        }),
      }
      await expect(select(bob)).resolves.toEqual({
        outcome: 'selected',
        did: bob.did,
      })
    })

    it('selects an account that set the posts’ labels to “hide”', async () => {
      mockPostsByReader = {
        [bob.did]: {
          [PARENT_URI]: postView(PARENT_URI, {labels: ['porn']}),
          [QUOTE_URI]: postView(QUOTE_URI, {labels: ['porn']}),
        },
      }
      mockModerationOpts = {
        [bob.did]: mockModerationOptsFor(bob.did, {labels: {porn: 'hide'}}),
      }
      await expect(select(bob)).resolves.toEqual({
        outcome: 'selected',
        did: bob.did,
      })
    })

    it('resolves the quote through the query publishing reads, as the account', async () => {
      await select(bob)

      expect(
        queryClient.getQueryData(
          accountResolveLinkQueryOptions({
            url: QUOTE_URL,
            accountDid: bob.did,
            getAccountClients: mockGetAccountClients as never,
          }).queryKey,
        ),
      ).toMatchObject({type: 'record', kind: 'post', record: {uri: QUOTE_URI}})
    })

    it('checks a post that a short link would quote', async () => {
      mockPostsByReader = {[bob.did]: {[PARENT_URI]: postView(PARENT_URI)}}
      const {result} = renderPostingAccount()
      let outcome: unknown
      await act(async () => {
        outcome = await result.current.select(bob, {
          interactions: {replyTo: PARENT_URI, quoteLinks: [SHORT_LINK]},
        })
      })
      expect(mockResolveShortLink).toHaveBeenCalledWith(SHORT_LINK)
      expect(mockGetPosts).toHaveBeenCalledWith(bob.did, [QUOTE_URI])
      expect(outcome).toEqual({interactionBlock: 'quote-not-visible'})
      expect(result.current.did).toBe(alice.did)
    })

    it('does not refuse a link to a web page', async () => {
      const {result} = renderPostingAccount()
      let outcome: unknown
      await act(async () => {
        outcome = await result.current.select(bob, {
          interactions: {
            replyTo: PARENT_URI,
            quoteLinks: ['https://example.com/'],
          },
        })
      })
      expect(outcome).toBe('selected')
      expect(mockResolveShortLink).not.toHaveBeenCalled()
    })

    it('does not check the current account', async () => {
      await expect(select(alice)).resolves.toEqual({
        outcome: 'selected',
        did: alice.did,
      })
      expect(mockGetPosts).not.toHaveBeenCalled()
    })

    it('selects nothing when the check cannot be made', async () => {
      mockGetPosts.mockRejectedValueOnce(new Error('offline'))
      const {result} = renderPostingAccount()

      await act(async () => {
        await expect(
          result.current.select(bob, {interactions}),
        ).rejects.toThrow('offline')
      })
      expect(result.current.did).toBe(alice.did)
    })
  })
})

describe('getQuoteLinks', () => {
  function post(embed: Partial<PostDraft['embed']>) {
    return {embed} as PostDraft
  }

  it('takes each post’s quote, or its link when it has no media', () => {
    expect(
      getQuoteLinks([
        post({quote: {type: 'link', uri: QUOTE_URL}}),
        post({
          quote: {type: 'link', uri: QUOTE_URL},
          link: {type: 'link', uri: 'https://example.com/'},
        }),
        post({link: {type: 'link', uri: SHORT_LINK}}),
        post({
          link: {type: 'link', uri: 'https://go.bsky.app/with-media'},
          media: {type: 'images', images: []},
        }),
        post({}),
      ]),
    ).toEqual([QUOTE_URL, QUOTE_URL, SHORT_LINK])
  })
})
