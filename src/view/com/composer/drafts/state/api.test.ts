import {type ComposerImage} from '#/state/gallery'
import {type ComposerState} from '#/view/com/composer/state/composer'
import {type app} from '#/lexicons'
import {composerStateToDraft} from './api'

jest.mock('#/lib/api/resolve', () => ({resolveLink: jest.fn()}))
jest.mock('#/lib/deviceName', () => ({getDeviceName: () => 'device'}))
jest.mock('#/lib/media/manip', () => ({getImageDim: jest.fn()}))
jest.mock('#/analytics/identifiers', () => ({getDeviceId: () => 'device'}))
jest.mock('#/state/queries/threadgate/util', () => ({
  threadgateAllowUISettingToAllowRecordValue: () => undefined,
}))
jest.mock('#/view/com/composer/state/composer', () => ({
  LEGACY_IMAGES_EMBED_MAX: 4,
}))
jest.mock('./storage', () => ({}))
jest.mock('./logger', () => ({logger: {debug: jest.fn()}}))

function image(id: string, localRefPath?: string) {
  return {
    alt: '',
    source: {id, path: `/cache/${id}.jpg`, width: 1, height: 1, mime: ''},
    localRefPath,
  } as ComposerImage
}

const state = {
  thread: {
    posts: [
      {
        richtext: {text: ''},
        labels: [],
        embed: {
          media: {
            type: 'images',
            images: [image('a', 'image:old'), image('b')],
          },
        },
      },
    ],
    threadgate: [],
    postgate: {},
  },
} as unknown as ComposerState

const clients = {} as Parameters<typeof composerStateToDraft>[0]

function paths(draft: app.bsky.draft.defs.Draft) {
  return draft.posts[0].embedGallery!.items.map(
    item => (item as app.bsky.draft.defs.DraftEmbedImage).localRef.path,
  )
}

describe('composerStateToDraft', () => {
  it('reuses the path an image was loaded from', async () => {
    const {draft, localRefPaths, imageLocalRefPaths} =
      await composerStateToDraft(clients, state)
    const [a, b] = paths(draft)
    expect(a).toBe('image:old')
    expect(b).toMatch(/^image:/)
    expect(localRefPaths).toEqual(
      new Map([
        ['image:old', '/cache/a.jpg'],
        [b, '/cache/b.jpg'],
      ]),
    )
    expect(imageLocalRefPaths).toEqual(
      new Map([
        ['a', 'image:old'],
        ['b', b],
      ]),
    )
  })

  it('gives every image a new path when asked for fresh ones', async () => {
    const {draft, localRefPaths, imageLocalRefPaths} =
      await composerStateToDraft(clients, state, {freshLocalRefs: true})
    const [a] = paths(draft)
    expect(a).not.toBe('image:old')
    expect(localRefPaths.has('image:old')).toBe(false)
    expect(localRefPaths.get(a)).toBe('/cache/a.jpg')
    expect(imageLocalRefPaths.get('a')).toBe(a)
  })
})

describe('composerStateToDraft videos', () => {
  const draftFile = 'file:///drafts/video%3Aold'
  const loadedRef = 'video:video/mp4:old.mp4'
  const videoState = {
    thread: {
      posts: [
        {
          richtext: {text: ''},
          labels: [],
          embed: {
            media: {
              type: 'video',
              video: {
                status: 'done',
                video: {uri: draftFile, mimeType: 'video/mp4', size: 1},
                altText: '',
                captions: [],
              },
            },
          },
        },
      ],
      threadgate: [],
      postgate: {},
    },
    loadedMediaMap: new Map([[loadedRef, draftFile]]),
  } as unknown as ComposerState

  function videoPath(draft: app.bsky.draft.defs.Draft) {
    return draft.posts[0].embedVideos![0].localRef.path
  }

  /*
   * Saving it under a new path would delete the file the composer still reads
   * the video from.
   */
  it('reuses the path a video was loaded from while it is read from there', async () => {
    const {draft, localRefPaths} = await composerStateToDraft(
      clients,
      videoState,
    )
    expect(videoPath(draft)).toBe(loadedRef)
    expect(localRefPaths).toEqual(new Map([[loadedRef, draftFile]]))
  })

  it('gives a video a new path when asked for fresh ones', async () => {
    const {draft} = await composerStateToDraft(clients, videoState, {
      freshLocalRefs: true,
    })
    expect(videoPath(draft)).not.toBe(loadedRef)
    expect(videoPath(draft)).toMatch(/^video:video\/mp4:.+\.mp4$/)
  })
})
