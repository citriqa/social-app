import type * as bsky from '#/types/bsky'

export function isBlockedOrBlocking(profile: bsky.profile.AnyProfileView) {
  return Boolean(profile.viewer?.blockedBy || profile.viewer?.blocking)
}

/**
 * Whether a block stands between the viewer and `profile`, in either
 * direction, directly or through a block list the viewer subscribes to. Posts
 * across such a block can't be liked, reposted, replied to or quoted.
 */
export function isInteractionBlocked(profile: bsky.profile.AnyProfileView) {
  return isBlockedOrBlocking(profile) || !!profile.viewer?.blockingByList
}

export function isMuted(profile: bsky.profile.AnyProfileView) {
  return profile.viewer?.muted || profile.viewer?.mutedByList
}
