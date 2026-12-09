import {
  mergeModUIResults,
  moderateViewExternal,
  type ModerationDecision,
  type ModerationOpts,
} from '@bsky/sdk/moderation'

import {type app} from '#/lexicons'

/**
 * Moderation UI for rich external cards (AtCard, StandardSiteEmbed),
 * respecting any moderation labels attached to the `viewExternal` itself. The
 * SDK's `moderatePost` only covers post-level labels, so the external view's
 * labels produce their own decision, merged with the post-level media
 * moderation (if any - composer previews have no post yet).
 */
export function moderateExternalCard({
  external,
  moderationOpts,
  postModeration,
}: {
  external: app.bsky.embed.external.ViewExternal
  moderationOpts: ModerationOpts | undefined
  postModeration?: ModerationDecision
}) {
  /*
   * The card is both the "content" and the "media" of the embed, so merge
   * the two contexts: label defs with `blurs: content` act on `contentView`,
   * while defs with `blurs: media` act on `contentMedia`.
   */
  const moduis = [postModeration?.ui('contentMedia')]
  if (moderationOpts && external.labels?.length) {
    const decision = moderateViewExternal(external, moderationOpts)
    moduis.push(decision.ui('contentView'), decision.ui('contentMedia'))
  }
  return mergeModUIResults(...moduis)
}
