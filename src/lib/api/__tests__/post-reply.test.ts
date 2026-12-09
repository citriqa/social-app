import {RichText} from '@bsky/sdk/richtext'
import {QueryClient} from '@tanstack/react-query'

import {type ThreadDraft} from '#/view/com/composer/state/composer'
import {app} from '#/lexicons'
import {post, ReplyNotAllowedError} from '../index'

// Publishing hashes the record, so use the real CID implementation.
jest.unmock('multiformats/cid')
jest.unmock('multiformats/hashes/hasher')
// Keep the app shell and native media modules out of these record checks.
jest.mock('#/state/session', () => ({}))
jest.mock('#/state/queries/resolve-link', () => ({}))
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

const PARENT = 'at://did:plc:author/app.bsky.feed.post/1'

function thread(): ThreadDraft {
  return {
    posts: [
      {
        id: 'post',
        richtext: new RichText({text: 'hello'}),
        shortenedGraphemeLength: 5,
        labels: [],
        embed: {quote: undefined, media: undefined, link: undefined},
      },
    ],
    postgate: {} as ThreadDraft['postgate'],
    threadgate: [{type: 'everybody'}],
  }
}

/** Publishes a reply as Bob, whose view of the parent post is given. */
function replyAsBob(parent: {
  viewer?: {replyDisabled?: boolean}
  author: {
    viewer?: {blocking?: string; blockedBy?: boolean; blockingByList?: object}
  }
}) {
  const appviewCall = jest.fn((method: unknown) =>
    method === app.bsky.feed.getPosts
      ? Promise.resolve({
          posts: [
            {
              uri: PARENT,
              cid: 'bafyreiaxduxpwdpjgvve3klfs4flkwjwfqiurszw4o6jvjarpqqmeqwiza',
              record: {$type: 'app.bsky.feed.post', text: 'parent'},
              ...parent,
            },
          ],
        })
      : Promise.resolve({}),
  )
  const pdsCall = jest.fn(() => Promise.resolve({}))
  return {
    pdsCall,
    result: post(new QueryClient(), {
      thread: thread(),
      replyTo: PARENT,
      clients: {
        did: 'did:plc:bob',
        appviewClient: {call: appviewCall} as never,
        chatClient: {} as never,
        pdsClient: {call: pdsCall, assertDid: 'did:plc:bob'} as never,
      },
      currentAccountDid: 'did:plc:alice',
    }),
  }
}

describe('post, replying', () => {
  it('refuses a reply the thread’s settings do not allow', async () => {
    const {result, pdsCall} = replyAsBob({
      viewer: {replyDisabled: true},
      author: {},
    })

    await expect(result).rejects.toBeInstanceOf(ReplyNotAllowedError)
    expect(pdsCall).not.toHaveBeenCalled()
  })

  it.each([
    ['the author blocks the posting account', {blockedBy: true}],
    ['the posting account blocks the author', {blocking: 'at://block'}],
    [
      'the posting account blocks the author through a list',
      {blockingByList: {}},
    ],
  ])('refuses a reply when %s', async (_, authorViewer) => {
    const {result, pdsCall} = replyAsBob({author: {viewer: authorViewer}})

    await expect(result).rejects.toBeInstanceOf(ReplyNotAllowedError)
    expect(pdsCall).not.toHaveBeenCalled()
  })

  it('publishes a reply that is allowed', async () => {
    const {result, pdsCall} = replyAsBob({author: {viewer: {}}})

    await expect(result).resolves.toMatchObject({uris: [expect.any(String)]})
    expect(pdsCall).toHaveBeenCalledTimes(1)
  })
})
