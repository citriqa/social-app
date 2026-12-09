import {useLayoutEffect, useRef} from 'react'
import {type DidString} from '@atproto/syntax'

import {useNonReactiveCallback} from '#/lib/hooks/useNonReactiveCallback'
import {type ThreadDraft} from '#/view/com/composer/state/composer'

/**
 * Ties the posting account to the videos in the thread. Video blobs are
 * uploaded as soon as they are picked, to the repo of the account that will
 * publish the post, so that account must not change while a video is attached
 * or being prepared.
 */
export function useVideoAccountLock({
  thread,
  getLatestPostingDid,
}: {
  thread: ThreadDraft
  /** The posting account as of now, ahead of any render. */
  getLatestPostingDid: () => DidString
}) {
  /** Videos being prepared to be added to the thread. */
  const preparingCountRef = useRef(0)
  /**
   * Set when a video is added and cleared once the thread with it has
   * rendered, so the lock holds before `thread` shows the video.
   */
  const addedRef = useRef(false)
  useLayoutEffect(() => {
    addedRef.current = false
  }, [thread])

  /**
   * Whether the posting account must stay as it is: a video is attached, or
   * about to be.
   */
  const isLocked = useNonReactiveCallback(
    () =>
      preparingCountRef.current > 0 ||
      addedRef.current ||
      thread.posts.some(post => post.embed.media?.type === 'video'),
  )

  /**
   * Holds the lock while a video is prepared. Call the returned function once
   * it is added or abandoned; calls after the first do nothing.
   */
  const startPreparing = useNonReactiveCallback(() => {
    preparingCountRef.current++
    let isPreparing = true
    return () => {
      if (isPreparing) {
        isPreparing = false
        preparingCountRef.current--
      }
    }
  })

  /**
   * Marks a video as added to the thread, holding the lock until the thread
   * shows it, and returns the account it belongs to: the posting account as of
   * now, which may be newer than the one the caller was rendered with.
   * Dispatch the video in the same task, before anything else can run.
   */
  const claim = useNonReactiveCallback((): DidString => {
    addedRef.current = true
    return getLatestPostingDid()
  })

  return {isLocked, startPreparing, claim}
}

/**
 * Stops every video in the thread still being prepared, for when the account
 * it is uploaded as can no longer post. Returns each one's post and signal,
 * to mark it failed with an `abort_with_error` video action.
 */
export function abortVideoUploads(
  thread: ThreadDraft,
): {postId: string; signal: AbortSignal}[] {
  return thread.posts.flatMap(post => {
    const media = post.embed.media
    if (
      media?.type !== 'video' ||
      media.video.status === 'error' ||
      media.video.status === 'done'
    ) {
      return []
    }
    const {abortController} = media.video
    abortController.abort()
    return [{postId: post.id, signal: abortController.signal}]
  })
}
