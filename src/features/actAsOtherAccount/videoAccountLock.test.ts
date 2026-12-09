import {type DidString} from '@atproto/syntax'
import {renderHook} from '@testing-library/react-native'

import {type ThreadDraft} from '#/view/com/composer/state/composer'
import {abortVideoUploads, useVideoAccountLock} from './videoAccountLock'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

function thread(withVideo: boolean): ThreadDraft {
  return {
    posts: [
      {
        embed: {
          quote: undefined,
          link: undefined,
          media: withVideo ? ({type: 'video'} as never) : undefined,
        },
      } as ThreadDraft['posts'][number],
    ],
    postgate: {} as never,
    threadgate: [],
  }
}

function setup() {
  let postingDid = ALICE
  const hook = renderHook(
    ({thread: t}: {thread: ThreadDraft}) =>
      useVideoAccountLock({
        thread: t,
        getLatestPostingDid: () => postingDid,
      }),
    {initialProps: {thread: thread(false)}},
  )
  return {
    ...hook,
    setPostingDid(did: DidString) {
      postingDid = did
    },
  }
}

describe('useVideoAccountLock', () => {
  it('locks while a video is prepared, as when probed or restored from a draft', () => {
    const {result} = setup()

    const first = result.current.startPreparing()
    const second = result.current.startPreparing()
    expect(result.current.isLocked()).toBe(true)

    first()
    first()
    expect(result.current.isLocked()).toBe(true)
    second()
    expect(result.current.isLocked()).toBe(false)
  })

  it('locks from the moment a video is added until it is removed', () => {
    const {result, rerender} = setup()

    result.current.claim()
    // Before the thread with the video has rendered.
    expect(result.current.isLocked()).toBe(true)

    rerender({thread: thread(true)})
    expect(result.current.isLocked()).toBe(true)

    rerender({thread: thread(false)})
    expect(result.current.isLocked()).toBe(false)
  })

  it('gives a video to the posting account as of the claim', () => {
    const {result, setPostingDid} = setup()
    // As a callback rendered before the change would hold it.
    const {claim} = result.current

    setPostingDid(BOB)

    expect(claim()).toBe(BOB)
  })
})

describe('abortVideoUploads', () => {
  function videoPost(id: string, status: string) {
    return {
      id,
      embed: {
        quote: undefined,
        link: undefined,
        media: {
          type: 'video',
          video: {status, abortController: new AbortController()},
        },
      },
    } as unknown as ThreadDraft['posts'][number]
  }

  it('stops only the videos still being prepared', () => {
    const posts = [
      videoPost('compressing', 'compressing'),
      videoPost('uploading', 'uploading'),
      videoPost('done', 'done'),
      videoPost('error', 'error'),
    ]
    const stopped = abortVideoUploads({
      posts,
      postgate: {} as never,
      threadgate: [],
    })

    expect(stopped.map(v => v.postId)).toEqual(['compressing', 'uploading'])
    expect(stopped.every(v => v.signal.aborted)).toBe(true)
    const signalOf = (i: number) => {
      const media = posts[i].embed.media
      return media?.type === 'video' && media.video.abortController.signal
    }
    expect(signalOf(2)).toHaveProperty('aborted', false)
    expect(signalOf(3)).toHaveProperty('aborted', false)
  })
})
