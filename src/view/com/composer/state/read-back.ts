import {type Client} from '@atproto/lex'
import {type AtUriString} from '@atproto/syntax'

import {retry} from '#/lib/async/retry'
import {until} from '#/lib/async/until'
import {type OnPostSuccessData} from '#/state/shell/composer'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'

/**
 * Reads a just-published thread back until the appview has every post of it.
 * Rejects if it still does not after a few tries.
 */
export async function readBackThread(
  appview: Client,
  {uri, postCount}: {uri: string; postCount: number},
): Promise<app.bsky.unspecced.getPostThreadV2.ThreadItem[]> {
  return retry(
    5,
    _e => true,
    async () => {
      const res = await appview.call(app.bsky.unspecced.getPostThreadV2, {
        anchor: uri as AtUriString,
        above: false,
        below: postCount - 1,
        branchingFactor: 1,
      })
      if (res.thread.length !== postCount) {
        throw new Error(`composer: app view is not ready`)
      }
      if (
        !res.thread.every(p =>
          bsky.isType(app.bsky.unspecced.defs.threadItemPost, p.value),
        )
      ) {
        throw new Error(`composer: app view returned non-post items`)
      }
      return res.thread
    },
    1e3,
  )
}

/**
 * Tells the current account's screens about a published thread: the
 * post-created event refreshes its feeds, and the callbacks of whoever opened
 * the composer get the thread as read back. When the thread quotes a post,
 * the callbacks wait until the quoted post's quote count has changed, since
 * they refetch it.
 *
 * A thread published as another account is not handed over at all, and
 * nothing is read about it for the current account: whether, and when, the
 * current account may be shown another account's post is not settled.
 */
export function handOffPublishedThread({
  isPostingAsCurrentAccount,
  appview,
  postUri,
  isReply,
  postSuccessData,
  quote,
  onPost,
  onPostSuccess,
  emitPostCreated,
}: {
  isPostingAsCurrentAccount: boolean
  /**
   * The current account's appview, to wait on the quoted post with. Without
   * one, the callbacks are called right away.
   */
  appview: Client | undefined
  postUri: string | undefined
  isReply: boolean
  /** The thread as the current account read it back, if it did. */
  postSuccessData: OnPostSuccessData
  /** The post the thread quotes, as passed to the composer. */
  quote?: Pick<app.bsky.feed.defs.PostView, 'uri' | 'quoteCount'>
  onPost?: (postUri: string | undefined) => void
  onPostSuccess?: (data: OnPostSuccessData) => void
  emitPostCreated: () => void
}) {
  if (!isPostingAsCurrentAccount) {
    return
  }
  if (postUri && !isReply) {
    emitPostCreated()
  }
  if (quote && appview) {
    void whenAppViewReady(appview, quote.uri, res => {
      const anchor = res?.thread.at(0)
      if (
        bsky.isType(app.bsky.unspecced.defs.threadItemPost, anchor?.value) &&
        anchor.value.post.quoteCount !== quote.quoteCount
      ) {
        onPost?.(postUri)
        onPostSuccess?.(postSuccessData)
        return true
      }
      return false
    })
  } else {
    onPost?.(postUri)
    onPostSuccess?.(postSuccessData)
  }
}

async function whenAppViewReady(
  client: Client,
  uri: string,
  fn: (
    res: app.bsky.unspecced.getPostThreadV2.$OutputBody | undefined,
    err: unknown,
  ) => boolean,
) {
  await until(
    5, // 5 tries
    1e3, // 1s delay between tries
    fn,
    () =>
      client.call(app.bsky.unspecced.getPostThreadV2, {
        anchor: uri as AtUriString,
        above: false,
        below: 0,
        branchingFactor: 0,
      }),
  )
}
