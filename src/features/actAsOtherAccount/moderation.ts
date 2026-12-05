import {
  moderatePost,
  type ModerationCause,
  type ModerationOpts,
} from '@bsky/sdk/moderation'

import {type app} from '#/lexicons'

/**
 * Whether an account, by its own moderation settings, would hide the post
 * with no way to reveal it, as it does with adult content its age assurance
 * or settings rule out. What the account couldn't reveal while current must
 * not be liked, reposted, saved, replied to or quoted as it from another
 * account's session. Anything it could reveal is allowed: a warning, a blur,
 * a mute, a label it set to "hide", or a post hidden on this device.
 *
 * Blocks also hide a post for good, but are left to the caller, which tells
 * them apart: they don't stop saving a post.
 */
export function isPostHiddenFromAccount(
  post: app.bsky.feed.defs.PostView,
  moderationOpts: ModerationOpts,
): boolean {
  const decision = moderatePost(post, moderationOpts)
  return (['contentList', 'contentView', 'contentMedia'] as const).some(
    context => {
      const ui = decision.ui(context)
      /*
       * A block sets `noOverride` too, so a label must be what sets it here.
       * Checking `ui.noOverride` as well keeps the SDK's exemption for the
       * account's own posts.
       */
      return (
        ui.noOverride &&
        ui.blurs.some(
          (cause: ModerationCause) =>
            cause.type === 'label' && cause.noOverride,
        )
      )
    },
  )
}
