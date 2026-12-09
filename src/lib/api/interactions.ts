import {type QueryClient} from '@tanstack/react-query'

import {
  EmbeddingDisabledError,
  PostNotFoundError,
  type ResolvedLink,
  resolvesSameForEveryAccount,
} from '#/lib/api/resolve'
import {isInteractionBlocked} from '#/lib/moderation/blocked-and-muted'
import {resolveLinkQueryOptions} from '#/state/queries/resolve-link'
import {type app} from '#/lexicons'

/**
 * Why an account cannot publish a post that replies to or quotes another, as
 * that account sees the post it replies to or quotes. Both the composer's
 * check when choosing who to post as and the publish itself use these rules.
 */
export type InteractionBlock =
  /** It cannot see the post being replied to. */
  | 'reply-not-visible'
  /** A block with the author, or the thread's reply settings, exclude it. */
  | 'reply-not-allowed'
  /** It cannot see a quoted post. */
  | 'quote-not-visible'
  /** A block with the author, or the author's quote settings, exclude it. */
  | 'quote-not-allowed'

/**
 * Why the viewer cannot reply to `parent`, given the viewer's own view of it
 * (undefined if the viewer can't see it). Replies the thread's settings don't
 * allow, and replies across a block with the author, are left out of the
 * thread, so publishing one would write a post nobody sees there.
 */
export function getReplyBlock(
  parent: app.bsky.feed.defs.PostView | undefined,
): Extract<InteractionBlock, `reply-${string}`> | undefined {
  if (!parent) {
    return 'reply-not-visible'
  }
  if (parent.viewer?.replyDisabled || isInteractionBlocked(parent.author)) {
    return 'reply-not-allowed'
  }
  return undefined
}

/**
 * Why the viewer cannot quote `quoted`, given the viewer's own view of it
 * (undefined if the viewer can't see it). Quotes the author's settings don't
 * allow, and quotes across a block with the author, don't show the post.
 */
export function getQuoteBlock(
  quoted: app.bsky.feed.defs.PostView | undefined,
): Extract<InteractionBlock, `quote-${string}`> | undefined {
  if (!quoted) {
    return 'quote-not-visible'
  }
  if (quoted.viewer?.embeddingDisabled || isInteractionBlocked(quoted.author)) {
    return 'quote-not-allowed'
  }
  return undefined
}

/**
 * The link through which a post would quote another when published: its
 * quote, or else, when it has no media, its link, which publishing embeds as a
 * quote if it resolves to a post (a short link may).
 */
export function getQuoteLink(embed: {
  quote: {uri: string} | undefined
  media: unknown
  link: {uri: string} | undefined
}): string | undefined {
  if (embed.quote) {
    return embed.quote.uri
  }
  if (embed.link && !embed.media) {
    return embed.link.uri
  }
  return undefined
}

/**
 * Why the reader whose clients are given cannot quote the post `url` resolves
 * to (see {@link getQuoteBlock}), read afresh through the resolve-link query,
 * so a block or quote setting made since the link was last resolved is not
 * missed. Otherwise, what the link resolves to, which links to anything but a
 * post quote nothing that could be refused; a plain web page, which never
 * resolves to a post, is not resolved at all. Rejects if the link can't be
 * resolved for any other reason.
 */
export async function getQuoteBlockForLink(
  queryClient: QueryClient,
  options: Parameters<typeof resolveLinkQueryOptions>[0],
): Promise<
  | {
      block: Extract<InteractionBlock, `quote-${string}`>
      /** The author's quote settings, rather than a block, exclude it. */
      isEmbeddingDisabled?: boolean
    }
  | {block?: undefined; resolved?: ResolvedLink}
> {
  if (resolvesSameForEveryAccount(options.url)) {
    return {}
  }
  let resolved: ResolvedLink
  try {
    resolved = await queryClient.fetchQuery({
      ...resolveLinkQueryOptions(options),
      staleTime: 0,
    })
  } catch (e) {
    if (e instanceof PostNotFoundError) {
      return {block: 'quote-not-visible'}
    }
    if (e instanceof EmbeddingDisabledError) {
      return {block: 'quote-not-allowed', isEmbeddingDisabled: true}
    }
    throw e
  }
  if (resolved.type === 'record' && resolved.kind === 'post') {
    const block = getQuoteBlock(resolved.view)
    if (block) {
      return {block}
    }
  }
  return {resolved}
}
