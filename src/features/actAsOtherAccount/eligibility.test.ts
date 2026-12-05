import {type ModerationOpts} from '@bsky/sdk/moderation'
import {QueryClient} from '@tanstack/react-query'

import {type app} from '#/lexicons'
import {
  getAccountActBlock,
  getInteractionBlock,
  getPostActBlock,
  readPostForAccount,
} from './eligibility'

const mockFetchAccountPost = jest.fn()
const mockFetchModerationOptsForAccount = jest.fn()

// Keep the session, queries and native modules out of these pure rules.
jest.mock('#/state/queries/post', () => ({
  fetchAccountPost: (...args: unknown[]) => mockFetchAccountPost(...args),
}))
jest.mock('#/state/session', () => ({}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  fetchModerationOptsForAccount: (...args: unknown[]) =>
    mockFetchModerationOptsForAccount(...args),
}))
jest.mock('#/ageAssurance/state', () => ({}))

const ACCOUNT = 'did:plc:alice'
const post = {
  $type: 'app.bsky.feed.defs#postView',
  uri: 'at://did:plc:author/app.bsky.feed.post/1',
  cid: 'cid',
  author: {did: 'did:plc:author', handle: 'author.test'},
  record: {
    $type: 'app.bsky.feed.post',
    text: 'by the author',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  indexedAt: '2026-01-01T00:00:00.000Z',
} as app.bsky.feed.defs.PostView

/** The post, self-labelled as adult content. */
const adultPost = {
  ...post,
  labels: [
    {
      src: post.author.did,
      uri: post.uri,
      val: 'porn',
      cts: '2026-01-01T00:00:00.000Z',
    },
  ],
} as app.bsky.feed.defs.PostView

function opts(prefs: Partial<ModerationOpts['prefs']> = {}): ModerationOpts {
  return {
    userDid: ACCOUNT,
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

describe('getPostActBlock', () => {
  it.each([
    ['the author blocks the account', {blockedBy: true}],
    ['the account blocks the author', {blocking: 'at://block'}],
  ])('refuses a post when %s', (_, viewer) => {
    const blocked = {
      ...post,
      author: {...post.author, viewer},
    } as app.bsky.feed.defs.PostView
    expect(getPostActBlock(blocked, opts())).toBe('blocked')
    // Saving a post ignores blocks, as it does for the current account.
    expect(
      getInteractionBlock({post: blocked, moderationOpts: opts()}, 'bookmark'),
    ).toBeUndefined()
  })

  it('refuses a post the account’s moderation hides with no way to reveal it', () => {
    expect(getPostActBlock(adultPost, opts({adultContentEnabled: false}))).toBe(
      'hidden-by-moderation',
    )
  })

  it.each([
    ['a label it set to “hide”', adultPost, opts({labels: {porn: 'hide'}})],
    ['a post hidden on this device', post, opts({hiddenPosts: [post.uri]})],
    [
      'a muted word',
      post,
      opts({mutedWords: [{value: 'author', targets: ['content']}]}),
    ],
    [
      'a muted author',
      {...post, author: {...post.author, viewer: {muted: true}}},
      opts(),
    ],
    ['a label it warns about', adultPost, opts()],
  ])('allows %s', (_, subject, moderationOpts) => {
    expect(getPostActBlock(subject, moderationOpts)).toBeUndefined()
  })
})

describe('getAccountActBlock', () => {
  it('refuses an account still in the signup queue', async () => {
    await expect(
      getAccountActBlock({
        account: {
          service: 'https://pds.test/',
          did: ACCOUNT,
          handle: 'alice.test',
          signupQueued: true,
        },
        queryClient: new QueryClient(),
        getAccountClients: () => Promise.reject(new Error('unused')),
      }),
    ).resolves.toEqual({accountStatusBlock: 'signup-queued'})
  })
})

describe('readPostForAccount', () => {
  it('reads the post once the settings, and so the labelers to ask for, are known', async () => {
    let resolveOpts: (value: ModerationOpts) => void = () => {}
    mockFetchModerationOptsForAccount.mockReturnValue(
      new Promise(resolve => {
        resolveOpts = resolve
      }),
    )
    mockFetchAccountPost.mockResolvedValue(post)

    const read = readPostForAccount({
      did: ACCOUNT,
      uri: post.uri,
      queryClient: new QueryClient(),
      getAccountClients: jest.fn(),
    })
    await Promise.resolve()
    expect(mockFetchAccountPost).not.toHaveBeenCalled()

    resolveOpts(opts())
    await expect(read).resolves.toEqual({post, moderationOpts: opts()})
  })
})
