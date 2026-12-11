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

const clients = {} as Parameters<typeof composerStateToDraft>[0]

describe('composerStateToDraft', () => {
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
})
