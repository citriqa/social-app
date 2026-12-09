import {RichText} from '@bsky/sdk/richtext'
import {QueryClient} from '@tanstack/react-query'

import {PostNotFoundError, resolveLink} from '#/lib/api/resolve'
import {type ThreadDraft} from '#/view/com/composer/state/composer'
import {app} from '#/lexicons'
import {post, QuoteNotAllowedError} from '../index'

// Publishing hashes the record, so use the real CID implementation.
jest.unmock('multiformats/cid')
jest.unmock('multiformats/hashes/hasher')
// Keep the app shell and native media modules out of these record checks.
jest.mock('#/state/session', () => ({}))
jest.mock('#/state/queries/resolve-link', () => {
  const resolveLinkQueryOptions = ({
    url,
    clients,
  }: {
    url: string
    clients: never
  }) => ({
    queryKey: ['resolve-link', url],
    staleTime: Infinity,
    queryFn: () =>
      jest
        .requireActual<typeof import('#/lib/api/resolve')>('#/lib/api/resolve')
        .resolveLink(clients, url),
  })
  return {
    resolveLinkQueryOptions,
    fetchResolveLinkQuery: (
      queryClient: QueryClient,
      options: {url: string; clients: never},
    ) => queryClient.fetchQuery(resolveLinkQueryOptions(options)),
  }
})
jest.mock('#/state/queries/threadgate', () => ({
  createThreadgateRecord: jest.fn(),
  threadgateAllowUISettingToAllowRecordValue: jest.fn(() => undefined),
}))
jest.mock('#/lib/at-card', () => ({withCreator: jest.fn()}))
jest.mock('#/lib/media/manip', () => ({downloadAndResize: jest.fn()}))
jest.mock('#/state/gallery', () => ({
  compressImage: jest.fn(),
  createComposerImage: jest.fn(),
}))
jest.mock('../upload-blob', () => ({uploadBlob: jest.fn()}))

const QUOTED = 'at://did:plc:author/app.bsky.feed.post/1'
const QUOTED_URL = 'https://bsky.app/profile/did:plc:author/post/1'
const SHORT_URL = 'https://go.bsky.app/abc123'

function thread(
  embed: ThreadDraft['posts'][number]['embed'] = {
    quote: {type: 'link', uri: QUOTED_URL},
    media: undefined,
    link: undefined,
  },
): ThreadDraft {
  return {
    posts: [
      {
        id: 'post',
        richtext: new RichText({text: 'hello'}),
        shortenedGraphemeLength: 5,
        labels: [],
        embed,
      },
    ],
    postgate: {} as ThreadDraft['postgate'],
    threadgate: [{type: 'everybody'}],
  }
}

type QuotedView = {
  viewer?: {embeddingDisabled?: boolean}
  author: {
    viewer?: {blocking?: string; blockedBy?: boolean; blockingByList?: object}
  }
}

function getPostsReturning(quoted: QuotedView | undefined) {
  return jest.fn((method: unknown) =>
    method === app.bsky.feed.getPosts
      ? Promise.resolve({
          posts: quoted
            ? [
                {
                  uri: QUOTED,
                  cid: 'bafyreiaxduxpwdpjgvve3klfs4flkwjwfqiurszw4o6jvjarpqqmeqwiza',
                  record: {$type: 'app.bsky.feed.post', text: 'quoted'},
                  ...quoted,
                },
              ]
            : [],
        })
      : Promise.resolve({}),
  )
}

/**
 * Publishes a quote as Bob, whose view of the quoted post is given (undefined
 * if he can't see it).
 */
function quoteAsBob(
  quoted: QuotedView | undefined,
  queryClient = new QueryClient(),
  threadToPost = thread(),
) {
  const appviewCall = getPostsReturning(quoted)
  const pdsCall = jest.fn(() => Promise.resolve({}))
  return {
    pdsCall,
    result: post(queryClient, {
      thread: threadToPost,
      clients: {
        did: 'did:plc:bob',
        appviewClient: {call: appviewCall, did: 'did:plc:bob'} as never,
        chatClient: {} as never,
        pdsClient: {call: pdsCall, assertDid: 'did:plc:bob'} as never,
      },
      currentAccountDid: 'did:plc:alice',
    }),
  }
}

describe('post, quoting', () => {
  it.each([
    ['the author blocks the posting account', {blockedBy: true}],
    ['the posting account blocks the author', {blocking: 'at://block'}],
    [
      'the posting account blocks the author through a list',
      {blockingByList: {}},
    ],
  ])('refuses a quote when %s', async (_, authorViewer) => {
    const {result, pdsCall} = quoteAsBob({author: {viewer: authorViewer}})

    await expect(result).rejects.toBeInstanceOf(QuoteNotAllowedError)
    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('refuses a quote of a post the posting account can’t see', async () => {
    const {result, pdsCall} = quoteAsBob(undefined)

    await expect(result).rejects.toBeInstanceOf(PostNotFoundError)
    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('checks the quoted post afresh rather than trusting the cache', async () => {
    const queryClient = new QueryClient()
    // Resolved while the quote was allowed.
    await queryClient.fetchQuery({
      queryKey: ['resolve-link', QUOTED_URL],
      queryFn: () =>
        resolveLink(
          {
            appviewClient: {
              call: getPostsReturning({author: {viewer: {}}}),
            } as never,
            chatClient: {} as never,
          },
          QUOTED_URL,
        ),
    })

    const {result, pdsCall} = quoteAsBob(
      {author: {viewer: {blockedBy: true}}},
      queryClient,
    )

    await expect(result).rejects.toBeInstanceOf(QuoteNotAllowedError)
    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('checks a post a short link resolves to afresh rather than trusting the cache', async () => {
    const realFetch = global.fetch
    global.fetch = jest.fn(() =>
      Promise.resolve({
        status: 200,
        json: () => Promise.resolve({url: QUOTED_URL}),
      }),
    ) as never
    try {
      const queryClient = new QueryClient()
      // Resolved for the preview while the quote was allowed.
      await queryClient.fetchQuery({
        queryKey: ['resolve-link', SHORT_URL],
        queryFn: () =>
          resolveLink(
            {
              appviewClient: {
                call: getPostsReturning({author: {viewer: {}}}),
              } as never,
              chatClient: {} as never,
            },
            SHORT_URL,
          ),
      })

      const {result, pdsCall} = quoteAsBob(
        {author: {viewer: {blockedBy: true}}},
        queryClient,
        thread({
          quote: undefined,
          media: undefined,
          link: {type: 'link', uri: SHORT_URL},
        }),
      )

      await expect(result).rejects.toBeInstanceOf(QuoteNotAllowedError)
      expect(pdsCall).not.toHaveBeenCalled()
    } finally {
      global.fetch = realFetch
    }
  })

  it('publishes a quote that is allowed', async () => {
    const {result, pdsCall} = quoteAsBob({author: {viewer: {}}})

    await expect(result).resolves.toMatchObject({uris: [expect.any(String)]})
    expect(pdsCall).toHaveBeenCalledTimes(1)
  })
})
