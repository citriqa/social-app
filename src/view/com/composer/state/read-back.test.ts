import {type Client} from '@atproto/lex'

import {type OnPostSuccessData} from '#/state/shell/composer'
import {app} from '#/lexicons'
import {handOffPublishedThread, readBackThread} from './read-back'

jest.mock('#/lib/async/timeout', () => ({
  timeout: () => Promise.resolve(),
}))

const POST_URI = 'at://did:plc:alice/app.bsky.feed.post/1'
const QUOTED_URI = 'at://did:plc:carol/app.bsky.feed.post/2'

function threadItem(uri: string, quoteCount = 0) {
  return {
    uri,
    depth: 0,
    value: {
      $type: 'app.bsky.unspecced.defs#threadItemPost',
      post: {
        uri,
        cid: 'cid',
        author: {did: 'did:plc:alice', handle: 'alice.test'},
        record: {},
        indexedAt: '2026-01-01T00:00:00.000Z',
        quoteCount,
      },
      moreParents: false,
      moreReplies: 0,
      opThread: false,
      hiddenByThreadgate: false,
      mutedByViewer: false,
    },
  } as app.bsky.unspecced.getPostThreadV2.ThreadItem
}

function mockAppview(
  respond: (params: {anchor: string}) => {
    thread: app.bsky.unspecced.getPostThreadV2.ThreadItem[]
  },
) {
  const call = jest.fn((_method: unknown, params: {anchor: string}) =>
    Promise.resolve(respond(params)),
  )
  return {appview: {call} as unknown as Client, call}
}

const POST_SUCCESS_DATA: OnPostSuccessData = {
  posts: [threadItem(POST_URI)],
}

function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

describe('readBackThread', () => {
  it('reads until the appview has every post of the thread', async () => {
    let calls = 0
    const {appview, call} = mockAppview(() => {
      calls++
      return {
        thread:
          calls < 2
            ? [threadItem(POST_URI)]
            : [threadItem(POST_URI), threadItem(`${POST_URI}b`)],
      }
    })
    const thread = await readBackThread(appview, {uri: POST_URI, postCount: 2})
    expect(thread).toHaveLength(2)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('gives up after a few tries', async () => {
    const {appview} = mockAppview(() => ({thread: []}))
    await expect(
      readBackThread(appview, {uri: POST_URI, postCount: 1}),
    ).rejects.toThrow()
  })
})

describe('handOffPublishedThread', () => {
  function setup(
    overrides: Partial<Parameters<typeof handOffPublishedThread>[0]> = {},
  ) {
    const onPost = jest.fn()
    const onPostSuccess = jest.fn()
    const emitPostCreated = jest.fn()
    const {appview, call} = mockAppview(() => ({
      thread: [threadItem(QUOTED_URI, 1)],
    }))
    handOffPublishedThread({
      isPostingAsCurrentAccount: true,
      appview,
      postUri: POST_URI,
      isReply: false,
      postSuccessData: POST_SUCCESS_DATA,
      onPost,
      onPostSuccess,
      emitPostCreated,
      ...overrides,
    })
    return {onPost, onPostSuccess, emitPostCreated, call}
  }

  it('hands a thread published as the current account to its screens', () => {
    const {onPost, onPostSuccess, emitPostCreated} = setup()
    expect(emitPostCreated).toHaveBeenCalledTimes(1)
    expect(onPost).toHaveBeenCalledWith(POST_URI)
    expect(onPostSuccess).toHaveBeenCalledWith(POST_SUCCESS_DATA)
  })

  it('does not announce a reply as a new post', () => {
    const {onPostSuccess, emitPostCreated} = setup({isReply: true})
    expect(emitPostCreated).not.toHaveBeenCalled()
    expect(onPostSuccess).toHaveBeenCalledWith(POST_SUCCESS_DATA)
  })

  it('waits for the quoted post to count the quote', async () => {
    const {onPost, onPostSuccess, call} = setup({
      quote: {uri: QUOTED_URI, quoteCount: 0},
    })
    expect(onPost).not.toHaveBeenCalled()
    await flush()
    expect(call).toHaveBeenCalledWith(
      app.bsky.unspecced.getPostThreadV2,
      expect.objectContaining({anchor: QUOTED_URI}),
    )
    expect(onPost).toHaveBeenCalledWith(POST_URI)
    expect(onPostSuccess).toHaveBeenCalledWith(POST_SUCCESS_DATA)
  })

  it('tells the screens right away when there is no appview to wait on', () => {
    const {onPost, onPostSuccess} = setup({
      appview: undefined,
      quote: {uri: QUOTED_URI, quoteCount: 0},
    })
    expect(onPost).toHaveBeenCalledWith(POST_URI)
    expect(onPostSuccess).toHaveBeenCalledWith(POST_SUCCESS_DATA)
  })

  it('hands nothing over, and reads nothing, for a thread published as another account', async () => {
    const {onPost, onPostSuccess, emitPostCreated, call} = setup({
      isPostingAsCurrentAccount: false,
      quote: {uri: QUOTED_URI, quoteCount: 0},
    })
    await flush()
    expect(emitPostCreated).not.toHaveBeenCalled()
    expect(onPost).not.toHaveBeenCalled()
    expect(onPostSuccess).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })
})
