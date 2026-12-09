export class VideoTooLargeError extends Error {
  constructor() {
    super('Videos cannot be larger than 300 MB')
    this.name = 'VideoTooLargeError'
  }
}

/**
 * The message of an {@link UploadLimitError} when the video service says the
 * account can't upload for now but gives no reason. Like the service's own
 * messages, it is matched by whoever shows the error, who words it for the
 * account uploading.
 */
export const UPLOAD_LIMIT_REACHED_MESSAGE = 'Upload limit reached'

/**
 * The video service won't take an upload from the account. The message is the
 * service's own, or {@link UPLOAD_LIMIT_REACHED_MESSAGE}, untranslated.
 */
export class UploadLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UploadLimitError'
  }
}
