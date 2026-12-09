import {type Client} from '@atproto/lex'

import {AbortError} from '#/lib/async/cancelable'
import {type CompressedVideo} from '#/lib/media/video/types'
import {uploadVideoMultipart} from './multipart/upload'
import {getVideoUploadLimits} from './upload.shared'

export async function uploadVideo({
  video,
  client,
  dispatchUrl,
  setProgress,
  signal,
}: {
  video: CompressedVideo
  client: Client
  /** The account's PDS/dispatch URL, for the uploadBlob service-auth token. */
  dispatchUrl: string | URL
  setProgress: (progress: number) => void
  signal: AbortSignal
}) {
  if (signal.aborted) {
    throw new AbortError()
  }
  await getVideoUploadLimits(client)

  return await uploadVideoMultipart({
    video,
    client,
    dispatchUrl,
    setProgress,
    signal,
  })
}
