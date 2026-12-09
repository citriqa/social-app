import {useCallback, useMemo, useState} from 'react'
import {LayoutAnimation, Pressable, View} from 'react-native'
import {Image} from 'expo-image'
import {type DidString} from '@atproto/syntax'
import {moderatePost, type ModerationDecision} from '@bsky/sdk/moderation'
import {Trans, useLingui} from '@lingui/react/macro'

import {sanitizeDisplayName} from '#/lib/strings/display-names'
import {sanitizeHandle} from '#/lib/strings/handles'
import {
  useModerationOpts,
  useModerationOptsOverride,
} from '#/state/preferences/moderation-opts'
import {PostNotFoundError, usePostQuery} from '#/state/queries/post'
import {type ComposerOptsPostRef} from '#/state/shell/composer'
import {PreviewableUserAvatar} from '#/view/com/util/UserAvatar'
import {atoms as a, useTheme, utils, web} from '#/alf'
import * as Admonition from '#/components/Admonition'
import {LiveRegion} from '#/components/LiveRegion'
import {
  ModerationOptsGate,
  ModerationPlaceholder,
} from '#/components/moderation/ModerationOptsGate'
import {QuoteEmbed} from '#/components/Post/Embed'
import {ProfileBadges} from '#/components/ProfileBadges'
import {RetryAdmonition, useRetryableError} from '#/components/RetryAdmonition'
import {Text} from '#/components/Typography'
import {usePostingAccountMessages} from '#/features/actAsOtherAccount/usePostingAccountMessages'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'
import {parseEmbed} from '#/types/bsky/post'

/**
 * The post being replied to, as the account posting sees it. As the current
 * account, it is `replyTo`, with the moderation it was opened with. As another
 * account, for which the composer overrides the moderation settings, the post
 * is read again as that account and moderated with its settings, and the
 * author's hover card, which reads and acts as the current account, is off.
 *
 * Moderation applies to the author's avatar and pronouns, the image
 * thumbnails and any quoted post. The text and the author's name are always
 * shown: the reader saw the post before choosing to reply to it.
 */
export function ComposerReplyTo({
  replyTo,
  accountDid,
  accountHandle,
}: {
  replyTo: ComposerOptsPostRef
  /** The account posting the reply. */
  accountDid: DidString
  /** Its handle. */
  accountHandle: string
}) {
  const override = useModerationOptsOverride()
  if (!override) {
    return (
      <ComposerReplyToView
        author={replyTo.author}
        text={replyTo.text}
        embed={replyTo.embed}
        moderation={replyTo.moderation}
      />
    )
  }
  return (
    <ModerationOptsGate style={noticeStyle}>
      <ComposerReplyToAsAccount
        replyTo={replyTo}
        accountDid={accountDid}
        accountHandle={accountHandle}
      />
    </ModerationOptsGate>
  )
}

const noticeStyle = [a.mx_lg, a.mb_md]

function ComposerReplyToAsAccount({
  replyTo,
  accountDid,
  accountHandle,
}: {
  replyTo: ComposerOptsPostRef
  accountDid: DidString
  accountHandle: string
}) {
  const {t: l} = useLingui()
  const {interactionBlockMessage} = usePostingAccountMessages()
  const moderationOpts = useModerationOpts()
  const post = usePostQuery(replyTo.uri, {accountDid})
  const failure = useRetryableError({
    error: post.error,
    isLoading: post.isFetching,
    retry: () => void post.refetch(),
  })
  const cannotSee = failure.error instanceof PostNotFoundError
  const handle = sanitizeHandle(accountHandle, '@')
  const failedMessage = l`The post you’re replying to is hidden because it couldn’t be loaded for ${handle}.`
  const cannotSeeMessage = interactionBlockMessage('reply-not-visible', handle)

  /*
   * Only a notice goes in the live region: the post, once it loads, is not
   * announced.
   */
  let message = ''
  let notice
  let content
  if (failure.error && !cannotSee) {
    message = failedMessage
    notice = (
      <RetryAdmonition
        testID="composerReplyToRetry"
        retryLabel={l`Retry loading the post you’re replying to`}
        onRetry={failure.onRetry}
        isRetrying={failure.isRetrying}
        style={noticeStyle}>
        <Admonition.Text>{failedMessage}</Admonition.Text>
      </RetryAdmonition>
    )
  } else if ((!post.isSuccess && !cannotSee) || !moderationOpts) {
    content = <ModerationPlaceholder style={noticeStyle} />
  } else if (!post.isSuccess) {
    message = cannotSeeMessage
    notice = (
      <Admonition.Admonition type="warning" style={noticeStyle}>
        {cannotSeeMessage}
      </Admonition.Admonition>
    )
  } else {
    const {record} = post.data
    content = (
      <ComposerReplyToView
        author={post.data.author}
        text={bsky.isType(app.bsky.feed.post, record) ? record.text : ''}
        embed={post.data.embed}
        moderation={moderatePost(post.data, moderationOpts)}
        isOtherAccount
      />
    )
  }
  return (
    <>
      <LiveRegion message={message}>{notice}</LiveRegion>
      {content}
    </>
  )
}

function ComposerReplyToView({
  author,
  text,
  embed,
  moderation,
  isOtherAccount = false,
}: {
  author: app.bsky.actor.defs.ProfileViewBasic
  text: string
  embed: app.bsky.feed.defs.PostView['embed']
  moderation: ModerationDecision | undefined
  /** Whether this is another account's view, not the current account's. */
  isOtherAccount?: boolean
}) {
  const t = useTheme()
  const {t: l} = useLingui()
  const pronouns = moderation?.ui('profileView').blur
    ? undefined
    : author.pronouns?.trim()

  const [showFull, setShowFull] = useState(false)

  const onPress = useCallback(() => {
    setShowFull(prev => !prev)
    LayoutAnimation.configureNext({
      duration: 350,
      update: {type: 'spring', springDamping: 0.7},
    })
  }, [])

  const quoteEmbed = useMemo(() => {
    if (
      bsky.isType(app.bsky.embed.record.view, embed) &&
      bsky.isType(app.bsky.embed.record.viewRecord, embed.record) &&
      bsky.isType(app.bsky.feed.post, embed.record.value)
    ) {
      return embed
    } else if (
      bsky.isType(app.bsky.embed.recordWithMedia.view, embed) &&
      bsky.isType(app.bsky.embed.record.viewRecord, embed.record.record) &&
      bsky.isType(app.bsky.feed.post, embed.record.record.value)
    ) {
      return embed.record
    }
    return null
  }, [embed])
  const parsedQuoteEmbed = quoteEmbed
    ? parseEmbed({
        $type: 'app.bsky.embed.record#view',
        ...quoteEmbed,
      })
    : null

  const {images, totalNumber} = useMemo(() => {
    if (bsky.isType(app.bsky.embed.images.view, embed)) {
      return {images: embed.images, totalNumber: embed.images.length}
    } else if (bsky.isType(app.bsky.embed.gallery.view, embed)) {
      return {
        images: galleryItemsToImages(embed.items),
        totalNumber: embed.items.length,
      }
    } else if (bsky.isType(app.bsky.embed.recordWithMedia.view, embed)) {
      if (bsky.isType(app.bsky.embed.images.view, embed.media)) {
        return {
          images: embed.media.images,
          totalNumber: embed.media.images.length,
        }
      } else if (bsky.isType(app.bsky.embed.gallery.view, embed.media)) {
        return {
          images: galleryItemsToImages(embed.media.items),
          totalNumber: embed.media.items.length,
        }
      }
    }
    return {images: [], totalNumber: 0}
  }, [embed])

  return (
    <Pressable
      style={[
        a.flex_row,
        a.align_start,
        a.pt_xs,
        a.pb_lg,
        a.mb_md,
        a.mx_lg,
        a.border_b,
        t.atoms.border_contrast_medium,
        web(a.user_select_text),
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={l`Expand or collapse the full post you are replying to`}
      accessibilityHint="">
      <PreviewableUserAvatar
        size={42}
        profile={author}
        moderation={moderation?.ui('avatar')}
        type={author.associated?.labeler ? 'labeler' : 'user'}
        disableNavigation={true}
        disableHoverCard={isOtherAccount}
      />
      <View style={[a.flex_1, a.pl_md, a.pr_sm, a.gap_2xs]}>
        <View style={[a.flex_row, a.align_center, a.pr_xs]}>
          <Text
            style={[a.font_semi_bold, a.text_md, a.leading_snug, a.flex_shrink]}
            numberOfLines={1}
            emoji>
            {sanitizeDisplayName(
              author.displayName || sanitizeHandle(author.handle),
            )}
          </Text>
          <ProfileBadges profile={author} size="sm" style={[a.pl_xs]} />
          {pronouns && (
            // the display name truncates first so pronouns stay whole
            <Text
              emoji
              numberOfLines={1}
              testID="composerReplyToPronouns"
              style={[
                {paddingLeft: 10},
                a.flex_shrink_0,
                a.text_md,
                a.leading_snug,
                // matches the profile header's handle row
                {color: t.palette.contrast_600},
                web({unicodeBidi: 'isolate'}),
              ]}>
              {pronouns}
            </Text>
          )}
        </View>
        <View style={[a.flex_row, a.gap_md]}>
          <View style={[a.flex_1, a.flex_grow]}>
            <Text
              style={[a.text_md, a.leading_snug, t.atoms.text_contrast_high]}
              numberOfLines={!showFull ? 6 : undefined}
              emoji>
              {text}
            </Text>
          </View>
          {images && !moderation?.ui('contentMedia').blur && (
            <ComposerReplyToImages images={images} totalNumber={totalNumber} />
          )}
        </View>
        {showFull && parsedQuoteEmbed && parsedQuoteEmbed.type === 'post' && (
          <QuoteEmbed embed={parsedQuoteEmbed} linkDisabled />
        )}
      </View>
    </Pressable>
  )
}

function galleryItemsToImages(
  items: app.bsky.embed.gallery.View['items'],
): app.bsky.embed.images.ViewImage[] {
  // The reply-to thumbnail only renders up to 4 tiles; slicing here keeps
  // the existing layout switch valid for galleries up to 10 items.
  return items
    .filter(item => bsky.isType(app.bsky.embed.gallery.viewImage, item))
    .slice(0, 4)
    .map(item => ({
      thumb: item.thumbnail,
      fullsize: item.fullsize,
      alt: item.alt,
      aspectRatio: item.aspectRatio,
    }))
}

function ComposerReplyToImages({
  images,
  totalNumber,
}: {
  images: app.bsky.embed.images.ViewImage[]
  totalNumber: number
}) {
  const t = useTheme()

  return (
    <View
      style={[
        a.rounded_xs,
        a.overflow_hidden,
        a.mt_2xs,
        a.mx_xs,
        {
          height: 64,
          width: 64,
        },
      ]}>
      {(images.length === 1 && (
        <Image
          source={{uri: images[0].thumb}}
          style={[a.flex_1]}
          accessibilityIgnoresInvertColors
          useAppleWebpCodec
        />
      )) ||
        (images.length === 2 && (
          <View style={[a.flex_1, a.flex_row, a.gap_2xs]}>
            <Image
              source={{uri: images[0].thumb}}
              style={[a.flex_1]}
              accessibilityIgnoresInvertColors
              useAppleWebpCodec
            />
            <Image
              source={{uri: images[1].thumb}}
              style={[a.flex_1]}
              accessibilityIgnoresInvertColors
              useAppleWebpCodec
            />
          </View>
        )) ||
        (images.length === 3 && (
          <View style={[a.flex_1, a.flex_row, a.gap_2xs]}>
            <Image
              source={{uri: images[0].thumb}}
              style={[a.flex_1]}
              accessibilityIgnoresInvertColors
              useAppleWebpCodec
            />
            <View style={[a.flex_1, a.gap_2xs]}>
              <Image
                source={{uri: images[1].thumb}}
                style={[a.flex_1]}
                accessibilityIgnoresInvertColors
                useAppleWebpCodec
              />
              <Image
                source={{uri: images[2].thumb}}
                style={[a.flex_1]}
                accessibilityIgnoresInvertColors
                useAppleWebpCodec
              />
            </View>
          </View>
        )) ||
        (images.length === 4 && (
          <View style={[a.flex_1, a.gap_2xs]}>
            <View style={[a.flex_1, a.flex_row, a.gap_2xs]}>
              <Image
                source={{uri: images[0].thumb}}
                style={[a.flex_1]}
                accessibilityIgnoresInvertColors
                useAppleWebpCodec
              />
              <Image
                source={{uri: images[1].thumb}}
                style={[a.flex_1]}
                accessibilityIgnoresInvertColors
                useAppleWebpCodec
              />
            </View>
            <View style={[a.flex_1, a.flex_row, a.gap_2xs]}>
              <Image
                source={{uri: images[2].thumb}}
                style={[a.flex_1]}
                accessibilityIgnoresInvertColors
                useAppleWebpCodec
              />
              <View style={[a.relative, a.flex_1]}>
                <Image
                  source={{uri: images[3].thumb}}
                  style={[a.flex_1]}
                  accessibilityIgnoresInvertColors
                  useAppleWebpCodec
                />
                {totalNumber > 4 && (
                  <View
                    style={[
                      a.absolute,
                      a.inset_0,
                      a.align_center,
                      a.justify_center,
                      {backgroundColor: utils.alpha(t.palette.black, 0.6)},
                    ]}>
                    <Text
                      style={[
                        a.text_xs,
                        a.text_center,
                        t.atoms.shadow_sm,
                        {color: t.palette.white},
                      ]}>
                      <Trans comment="Number of images beyond the first 3">
                        +{totalNumber - 3}
                      </Trans>
                    </Text>
                  </View>
                )}
              </View>
            </View>
          </View>
        ))}
    </View>
  )
}
