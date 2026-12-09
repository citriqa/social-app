import {type ImagePickerAsset} from 'expo-image-picker'
import {type Client} from '@atproto/lex'
import {i18n} from '@lingui/core'

import {compressVideo} from '#/lib/media/video/compress'
import {
  UPLOAD_LIMIT_REACHED_MESSAGE,
  UploadLimitError,
} from '#/lib/media/video/errors'
import {type VideoTelemetry} from '#/lib/media/video/telemetry'
import {uploadVideo} from '#/lib/media/video/upload'
import {logger} from '#/logger'
import {
  createVideoState,
  processVideo,
  type VideoAction,
  videoReducer,
  type VideoState,
} from './video'

jest.mock('#/lib/media/video/compress', () => ({compressVideo: jest.fn()}))
jest.mock('#/lib/media/video/upload', () => ({uploadVideo: jest.fn()}))
jest.mock('#/lib/media/video/util', () => ({
  createTokenlessVideoServiceClient: jest.fn(),
}))

describe('videoReducer', () => {
  it('fails an aborted video with the error it was stopped for, and ignores it from then on', () => {
    const abortController = new AbortController()
    const {signal} = abortController
    let state: VideoState = createVideoState(
      {uri: 'file:///video.mp4'} as ImagePickerAsset,
      abortController,
      {} as VideoTelemetry,
    )
    abortController.abort()

    state = videoReducer(state, {type: 'to_error', error: 'stale', signal})
    expect(state.status).toBe('compressing')

    state = videoReducer(state, {
      type: 'abort_with_error',
      error: 'Signed out',
      signal,
    })
    expect(state).toMatchObject({status: 'error', error: 'Signed out'})

    state = videoReducer(state, {
      type: 'to_done',
      blobRef: {} as never,
      signal,
    })
    expect(state.status).toBe('error')
  })
})

describe('processVideo', () => {
  const telemetry = new Proxy({}, {get: () => () => {}}) as VideoTelemetry

  async function uploadError(
    message: string,
    options?: {otherAccountHandle?: string},
  ) {
    i18n.loadAndActivate({locale: 'en', messages: {}})
    jest.mocked(compressVideo).mockResolvedValue({
      uri: 'file:///video.mp4',
      size: 1,
      mimeType: 'video/mp4',
    })
    jest.mocked(uploadVideo).mockRejectedValue(new UploadLimitError(message))
    const actions: VideoAction[] = []
    await processVideo(
      {uri: 'file:///video.mp4'} as ImagePickerAsset,
      action => actions.push(action),
      {} as Client,
      'https://pds.test',
      new AbortController().signal,
      i18n,
      telemetry,
      options,
    )
    const error = actions.find(action => action.type === 'to_error')
    return error?.type === 'to_error' ? error.error : undefined
  }

  it('treats reaching the upload limit for now as expected', async () => {
    const loggerError = jest.spyOn(logger, 'error').mockImplementation()

    for (const otherAccountHandle of [undefined, '@bob.test']) {
      const error = await uploadError(UPLOAD_LIMIT_REACHED_MESSAGE, {
        otherAccountHandle,
      })
      // Worded for the user, not shown as the service's raw message.
      expect(error).toBeDefined()
      expect(error).not.toBe(UPLOAD_LIMIT_REACHED_MESSAGE)
    }
    expect(loggerError).not.toHaveBeenCalled()
    loggerError.mockRestore()
  })
})
