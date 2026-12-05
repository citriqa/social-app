import {type AtUriString} from '@atproto/syntax'

import {type app} from '#/lexicons'
import {type PostInteractionAsAccountKind} from './post'

/** Whether an account has an interaction with a post, and its record. */
export type InteractionState = {active: boolean; record?: AtUriString}

/**
 * The interaction state this device last wrote for an account other than the
 * current one, and what the appview showed when it was written. The appview
 * indexes writes with a delay, so the account's view of a post read straight
 * after toggling it misses that write; toggling again would then like a
 * second time instead of removing the first like. The current account's
 * interactions solve this with post shadows, which only describe the current
 * account.
 *
 * An entry is trusted only while the appview still shows what it showed
 * before the write, for a minute at most: once it shows anything else, it has
 * caught up with the write or the account changed the interaction elsewhere.
 * Entries are forgotten when the account signs out or becomes current (see
 * {@link forgetWrittenInteractions}).
 */
const writtenInteractions = new Map<
  string,
  {
    accountDid: string
    state: InteractionState
    before: InteractionState
    writtenAt: number
  }
>()
const WRITTEN_INTERACTION_TTL_MS = 60e3

function isSameInteractionState(a: InteractionState, b: InteractionState) {
  return a.active === b.active && a.record === b.record
}

/** Whether the interaction is on in a viewer state, and its record if any. */
function readInteraction(
  viewer: app.bsky.feed.defs.ViewerState,
  kind: PostInteractionAsAccountKind,
): InteractionState {
  switch (kind) {
    case 'like':
      return {active: !!viewer.like, record: viewer.like}
    case 'repost':
      return {active: !!viewer.repost, record: viewer.repost}
    case 'bookmark':
      return {active: !!viewer.bookmarked}
    default:
      return kind satisfies never
  }
}

export function interactionKey(
  accountDid: string,
  kind: PostInteractionAsAccountKind,
  postUri: string,
) {
  return `${accountDid} ${kind} ${postUri}`
}

/**
 * Whether an account has an interaction with a post, by its own view of the
 * post (see `fetchAccountPost`), or by what this device last wrote for it
 * where the appview has yet to reflect that.
 */
export function readInteractionAsAccount({
  accountDid,
  kind,
  postUri,
  viewer,
}: {
  accountDid: string
  kind: PostInteractionAsAccountKind
  postUri: string
  viewer: app.bsky.feed.defs.ViewerState
}): InteractionState {
  const key = interactionKey(accountDid, kind, postUri)
  const current = readInteraction(viewer, kind)
  const written = writtenInteractions.get(key)
  if (!written) {
    return current
  }
  const expired = Date.now() - written.writtenAt > WRITTEN_INTERACTION_TTL_MS
  if (expired || !isSameInteractionState(current, written.before)) {
    writtenInteractions.delete(key)
    return current
  }
  return written.state
}

/**
 * Remembers an interaction state written for an account, given the viewer
 * state the write was decided from, until the appview reflects it (see
 * {@link readInteractionAsAccount}).
 */
export function recordWrittenInteraction({
  accountDid,
  kind,
  postUri,
  viewer,
  state,
}: {
  accountDid: string
  kind: PostInteractionAsAccountKind
  postUri: string
  viewer: app.bsky.feed.defs.ViewerState
  state: InteractionState
}) {
  writtenInteractions.set(interactionKey(accountDid, kind, postUri), {
    accountDid,
    state,
    before: readInteraction(viewer, kind),
    writtenAt: Date.now(),
  })
}

/**
 * Forgets what was written for every account `keep` rejects, such as accounts
 * that signed out, or that became current and now read their own
 * interactions through post shadows.
 */
export function forgetWrittenInteractions(
  keep: (accountDid: string) => boolean,
) {
  for (const [key, {accountDid}] of writtenInteractions) {
    if (!keep(accountDid)) {
      writtenInteractions.delete(key)
    }
  }
}
