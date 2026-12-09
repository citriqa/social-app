import {type ImagePickerAsset} from 'expo-image-picker'
import {type UriString} from '@atproto/lex'
import {
  AtUri,
  type AtUriString,
  type DidString,
  toDatetimeString,
} from '@atproto/syntax'
import {RichText} from '@bsky/sdk/richtext'
import {nanoid} from 'nanoid/non-secure'

import {type Loadable} from '#/lib/loadable'
import {type VideoTelemetry} from '#/lib/media/video/telemetry'
import {type SelfLabel} from '#/lib/moderation'
import {insertMentionAt} from '#/lib/strings/mention-manip'
import {shortenLinks} from '#/lib/strings/rich-text-manip'
import {
  isBskyPostUrl,
  postUriToRelativePath,
  toBskyAppUrl,
} from '#/lib/strings/url-helpers'
import {logger} from '#/logger'
import {type ComposerImage, createInitialImages} from '#/state/gallery'
import {createPostgateRecord} from '#/state/queries/postgate/util'
import {
  type ThreadgateAllowUISetting,
  threadgateRecordToAllowUISetting,
} from '#/state/queries/threadgate'
import {type ComposerOpts} from '#/state/shell/composer'
import {
  type LinkFacetMatch,
  suggestLinkCardUri,
} from '#/view/com/composer/text-input/text-input-util'
import {type Gif} from '#/features/gifPicker/types'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'
import {
  createVideoState,
  type VideoAction,
  videoReducer,
  type VideoState,
} from './video'

type ImagesMedia = {
  type: 'images'
  images: ComposerImage[]
}

type GalleryMedia = {
  type: 'gallery'
  images: ComposerImage[]
}

type VideoMedia = {
  type: 'video'
  video: VideoState
}

type GifMedia = {
  type: 'gif'
  gif: Gif
  alt: string
}

type Link = {
  type: 'link'
  /*
   * A URL the user typed or pasted, validated by the link resolver rather than
   * at construction, so it carries lex's `uri` brand for the record and view
   * slots it flows into.
   */
  uri: UriString
}

// This structure doesn't exactly correspond to the data model.
// Instead, it maps to how the UI is organized, and how we present a post.
export type EmbedDraft = {
  // We'll always submit quote and actual media (images, video, gifs) chosen by the user.
  quote: Link | undefined
  media: ImagesMedia | GalleryMedia | VideoMedia | GifMedia | undefined
  // This field may end up ignored if we have more important things to display than a link card:
  link: Link | undefined
}

export type PostDraft = {
  id: string
  richtext: RichText
  labels: SelfLabel[]
  embed: EmbedDraft
  shortenedGraphemeLength: number
}

export type PostAction =
  | {type: 'update_richtext'; richtext: RichText}
  | {type: 'update_labels'; labels: SelfLabel[]}
  | {type: 'embed_add_images'; images: ComposerImage[]}
  | {type: 'embed_update_image'; image: ComposerImage}
  | {type: 'embed_remove_image'; image: ComposerImage}
  | {
      type: 'embed_add_video'
      asset: ImagePickerAsset
      abortController: AbortController
      telemetry: VideoTelemetry
    }
  | {type: 'embed_remove_video'}
  | {type: 'embed_update_video'; videoAction: VideoAction}
  | {type: 'embed_add_uri'; uri: UriString}
  | {type: 'embed_remove_quote'}
  | {type: 'embed_remove_link'}
  | {type: 'embed_add_gif'; gif: Gif}
  | {type: 'embed_update_gif'; alt: string}
  | {type: 'embed_remove_gif'}

export type ThreadDraft = {
  posts: PostDraft[]
  postgate: app.bsky.feed.postgate.Main
  threadgate: ThreadgateAllowUISetting[]
}

export type ComposerState = {
  thread: ThreadDraft
  activePostIndex: number
  mutableNeedsFocusActive: boolean
  /** ID of the draft being edited, if any. Used to update existing draft on save. */
  draftId?: string
  /** The account whose drafts hold {@link draftId}. */
  draftAccountDid?: DidString
  /** Whether the composer has been modified since loading a draft. */
  isDirty: boolean
  /** Where the thread's reply (threadgate) and quote (postgate) settings came from. */
  interactionSettingsOrigin: {
    threadgate: InteractionGateOrigin
    postgate: InteractionGateOrigin
  }
  /** Map of localId -> loaded media path/URL for the current draft. Used for re-saving without re-copying media. */
  loadedMediaMap?: Map<string, string>
  /** localRef paths of the draft as last loaded or saved. Used to delete orphaned media on save and the draft's media after publishing. */
  originalLocalRefs?: Set<string>
}

/**
 * Where one of the thread's interaction gates came from. Until it is chosen,
 * it follows the posting account's default.
 */
export type InteractionGateOrigin =
  /** Shown while the defaults load; never published. */
  | {type: 'placeholder'}
  /** This account's default. */
  | {type: 'default'; account: DidString}
  /** Chosen by the user, or restored from a draft. */
  | {type: 'chosen'}

/** An account's default interaction settings, which may still be loading. */
export type AccountInteractionSettings = {
  account: DidString
  settings: Loadable<app.bsky.actor.defs.PostInteractionSettingsPref>
}

export type ComposerAction =
  | {type: 'update_postgate'; postgate: app.bsky.feed.postgate.Main}
  | {type: 'update_threadgate'; threadgate: ThreadgateAllowUISetting[]}
  | {
      /**
       * Saving the interaction settings dialog, which holds both the reply and
       * the quote settings, chooses both, whether or not either was changed.
       */
      type: 'choose_interaction_settings'
    }
  | {
      type: 'update_post'
      postId: string
      postAction: PostAction
    }
  | {
      type: 'add_post'
    }
  | {
      type: 'remove_post'
      postId: string
    }
  | {
      type: 'focus_post'
      postId: string
    }
  | {
      type: 'restore_from_draft'
      draftId: string
      draftAccountDid: DidString
      posts: PostDraft[]
      threadgateAllow: app.bsky.draft.defs.Draft['threadgateAllow']
      postgateEmbeddingRules: app.bsky.draft.defs.Draft['postgateEmbeddingRules']

      /** Map of localRefPath -> loaded media path/URL */
      loadedMedia: Map<string, string>
      /** Set of original localRef paths from the draft. Used to identify orphaned media on save. */
      originalLocalRefs: Set<string>
    }
  | {
      type: 'clear'
      initInteractionSettings: AccountInteractionSettings
    }
  | {
      /** Applies an account's defaults to the gates that were not chosen. */
      type: 'apply_default_interaction_settings'
      account: DidString
      settings: app.bsky.actor.defs.PostInteractionSettingsPref
    }
  | {
      /**
       * Drops lists `account` does not own from reply settings the user chose,
       * for when the post is to be published as `account`. See
       * {@link withoutOthersLists}.
       */
      type: 'drop_others_lists_from_chosen_threadgate'
      account: DidString
    }
  | {
      type: 'mark_saved'
      draftId: string
      draftAccountDid: DidString
      /** The localRef paths the saved draft now references. */
      localRefs: Set<string>
      /**
       * Set when the save moved the draft to another account's drafts, which
       * gives it its own copies of the media.
       */
      moved?: {
        /** The localRef path each image was saved under, by its source ID. */
        imageLocalRefPaths: Map<string, string>
        /** The path each copy is read from, by the path it was copied from. */
        copiedPaths: Map<string, string>
        /** The moved draft's media, as {@link ComposerState.loadedMediaMap}. */
        loadedMedia: Map<string, string>
      }
    }

/**
 * Threshold for picking between embed variants. <= this count uses the
 * legacy `app.bsky.embed.images` shape; > this count promotes to
 * `app.bsky.embed.gallery`. Named to flag that if/when we deprecate the
 * legacy images embed entirely, this constant (and the variant split it
 * gates) should go away.
 */
export const LEGACY_IMAGES_EMBED_MAX = 4
export const MAX_GALLERY_IMAGES = 10

/**
 * Picks the embed variant for a set of images. <=4 lands in the legacy
 * `app.bsky.embed.images` shape; >4 promotes to `app.bsky.embed.gallery`.
 * Anything beyond the gallery cap is dropped by the hard slice; callers
 * should already have enforced the cap upstream (picker, paste, etc),
 * and the reducer logs a warning when the cap is exceeded so the UI
 * layer can surface a toast.
 */
function imagesToMediaVariant(
  images: ComposerImage[],
): ImagesMedia | GalleryMedia {
  return images.length <= LEGACY_IMAGES_EMBED_MAX
    ? {type: 'images', images: images.slice(0, LEGACY_IMAGES_EMBED_MAX)}
    : {type: 'gallery', images: images.slice(0, MAX_GALLERY_IMAGES)}
}

export function composerReducer(
  state: ComposerState,
  action: ComposerAction,
): ComposerState {
  switch (action.type) {
    case 'update_postgate': {
      return {
        ...state,
        isDirty: true,
        interactionSettingsOrigin: {
          ...state.interactionSettingsOrigin,
          postgate: {type: 'chosen'},
        },
        thread: {
          ...state.thread,
          postgate: action.postgate,
        },
      }
    }
    case 'update_threadgate': {
      return {
        ...state,
        isDirty: true,
        interactionSettingsOrigin: {
          ...state.interactionSettingsOrigin,
          threadgate: {type: 'chosen'},
        },
        thread: {
          ...state.thread,
          threadgate: action.threadgate,
        },
      }
    }
    case 'choose_interaction_settings': {
      const {threadgate, postgate} = state.interactionSettingsOrigin
      if (threadgate.type === 'chosen' && postgate.type === 'chosen') {
        return state
      }
      return {
        ...state,
        isDirty: true,
        interactionSettingsOrigin: {
          threadgate: {type: 'chosen'},
          postgate: {type: 'chosen'},
        },
      }
    }
    case 'update_post': {
      let nextPosts = state.thread.posts
      const postIndex = state.thread.posts.findIndex(
        p => p.id === action.postId,
      )
      if (postIndex !== -1) {
        nextPosts = state.thread.posts.slice()
        nextPosts[postIndex] = postReducer(
          state.thread.posts[postIndex],
          action.postAction,
        )
      }
      return {
        ...state,
        isDirty: true,
        thread: {
          ...state.thread,
          posts: nextPosts,
        },
      }
    }
    case 'add_post': {
      const activePostIndex = state.activePostIndex
      const nextPosts = [...state.thread.posts]
      nextPosts.splice(activePostIndex + 1, 0, {
        id: nanoid(),
        richtext: new RichText({text: ''}),
        shortenedGraphemeLength: 0,
        labels: [],
        embed: {
          quote: undefined,
          media: undefined,
          link: undefined,
        },
      })
      return {
        ...state,
        isDirty: true,
        activePostIndex: activePostIndex + 1,
        mutableNeedsFocusActive: true,
        thread: {
          ...state.thread,
          posts: nextPosts,
        },
      }
    }
    case 'remove_post': {
      if (state.thread.posts.length < 2) {
        return state
      }
      let nextActivePostIndex = state.activePostIndex
      const indexToRemove = state.thread.posts.findIndex(
        p => p.id === action.postId,
      )
      let nextPosts = [...state.thread.posts]
      if (indexToRemove !== -1) {
        const postToRemove = state.thread.posts[indexToRemove]
        if (postToRemove.embed.media?.type === 'video') {
          postToRemove.embed.media.video.abortController.abort()
        }
        nextPosts.splice(indexToRemove, 1)
        nextActivePostIndex = Math.max(0, indexToRemove - 1)
      }
      return {
        ...state,
        isDirty: true,
        activePostIndex: nextActivePostIndex,
        mutableNeedsFocusActive: true,
        thread: {
          ...state.thread,
          posts: nextPosts,
        },
      }
    }
    case 'focus_post': {
      const nextActivePostIndex = state.thread.posts.findIndex(
        p => p.id === action.postId,
      )
      if (nextActivePostIndex === -1) {
        return state
      }
      return {
        ...state,
        activePostIndex: nextActivePostIndex,
      }
    }
    case 'restore_from_draft': {
      const {
        draftId,
        draftAccountDid,
        posts,
        threadgateAllow,
        postgateEmbeddingRules,
        loadedMedia,
        originalLocalRefs,
      } = action

      return {
        activePostIndex: 0,
        mutableNeedsFocusActive: true,
        draftId,
        draftAccountDid,
        isDirty: false,
        interactionSettingsOrigin: {
          threadgate: {type: 'chosen'},
          postgate: {type: 'chosen'},
        },
        loadedMediaMap: loadedMedia,
        originalLocalRefs,
        thread: {
          posts,
          postgate: createPostgateRecord({
            post: '',
            embeddingRules: postgateEmbeddingRules,
          }),
          threadgate: threadgateFromDraft(threadgateAllow),
        },
      }
    }
    case 'clear': {
      return createComposerState({
        initText: undefined,
        initMention: undefined,
        initImageUris: [],
        initQuoteUri: undefined,
        initInteractionSettings: action.initInteractionSettings,
      })
    }
    case 'apply_default_interaction_settings': {
      const origin: InteractionGateOrigin = {
        type: 'default',
        account: action.account,
      }
      const defaults = createInteractionGates(action.settings)
      const {threadgate, postgate} = state.interactionSettingsOrigin
      if (threadgate.type === 'chosen' && postgate.type === 'chosen') {
        return state
      }
      return {
        ...state,
        interactionSettingsOrigin: {
          threadgate: threadgate.type === 'chosen' ? threadgate : origin,
          postgate: postgate.type === 'chosen' ? postgate : origin,
        },
        thread: {
          ...state.thread,
          threadgate:
            threadgate.type === 'chosen'
              ? state.thread.threadgate
              : defaults.threadgate,
          postgate:
            postgate.type === 'chosen'
              ? state.thread.postgate
              : defaults.postgate,
        },
      }
    }
    case 'drop_others_lists_from_chosen_threadgate': {
      if (state.interactionSettingsOrigin.threadgate.type !== 'chosen') {
        return state
      }
      const {threadgate, removedListCount} = withoutOthersLists(
        state.thread.threadgate,
        action.account,
      )
      if (removedListCount === 0) {
        return state
      }
      return {
        ...state,
        isDirty: true,
        thread: {...state.thread, threadgate},
      }
    }
    case 'mark_saved': {
      const saved = {
        ...state,
        isDirty: false,
        draftId: action.draftId,
        draftAccountDid: action.draftAccountDid,
        /*
         * The saved draft now owns exactly these media files. Recording them
         * lets the next save delete copies it no longer references, and lets
         * publishing delete the draft along with its media.
         */
        originalLocalRefs: action.localRefs,
      }
      const {moved} = action
      if (!moved) {
        return saved
      }
      /*
       * From here on the composer edits the moved draft, whose media are
       * copies held under other paths than the draft it was moved from, which
       * may remain if removing it failed. Saving again or publishing must
       * reuse or delete the copies, never the files of that other draft.
       * Media read from that draft's files are read from their copies
       * instead, as those files are deleted once it is removed.
       */
      const draftFilePaths = new Set(state.loadedMediaMap?.values())
      const withMovedPath = (image: ComposerImage): ComposerImage => {
        const localRefPath = moved.imageLocalRefPaths.get(image.source.id)
        if (!localRefPath) {
          return image
        }
        const copyPath = moved.copiedPaths.get(
          image.transformed?.path || image.source.path,
        )
        if (!copyPath || !draftFilePaths.has(image.source.path)) {
          return {...image, localRefPath}
        }
        // The copy holds the image as edited, as loading the draft would.
        return {
          alt: image.alt,
          localRefPath,
          source: {
            ...(image.transformed ?? image.source),
            id: image.source.id,
            path: copyPath,
          },
        }
      }
      const withMovedVideoPath = (video: VideoState): VideoState => {
        const uri = video.video?.uri
        const copyPath = uri && moved.copiedPaths.get(uri)
        if (!video.video || !copyPath || !draftFilePaths.has(video.video.uri)) {
          return video
        }
        return {
          ...video,
          asset:
            video.asset?.uri === uri
              ? {...video.asset, uri: copyPath}
              : video.asset,
          video: {...video.video, uri: copyPath},
        } as VideoState
      }
      return {
        ...saved,
        loadedMediaMap: moved.loadedMedia,
        thread: {
          ...state.thread,
          posts: state.thread.posts.map(post => {
            const media = post.embed.media
            if (media?.type === 'video') {
              return {
                ...post,
                embed: {
                  ...post.embed,
                  media: {...media, video: withMovedVideoPath(media.video)},
                },
              }
            }
            if (media?.type !== 'images' && media?.type !== 'gallery') {
              return post
            }
            return {
              ...post,
              embed: {
                ...post.embed,
                media: {...media, images: media.images.map(withMovedPath)},
              },
            }
          }),
        },
      }
    }
  }
}

function postReducer(state: PostDraft, action: PostAction): PostDraft {
  switch (action.type) {
    case 'update_richtext': {
      return {
        ...state,
        richtext: action.richtext,
        shortenedGraphemeLength: getShortenedLength(action.richtext),
      }
    }
    case 'update_labels': {
      return {
        ...state,
        labels: action.labels,
      }
    }
    case 'embed_add_images': {
      if (action.images.length === 0) {
        return state
      }
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      const prevCount =
        prevMedia?.type === 'images' || prevMedia?.type === 'gallery'
          ? prevMedia.images.length
          : 0
      const incomingCount = prevCount + action.images.length
      if (incomingCount > MAX_GALLERY_IMAGES) {
        // Defense in depth: callers (applyGalleryCap in Composer) should have
        // already trimmed and surfaced a toast. The hard slice in
        // imagesToMediaVariant still drops the excess so the cap holds.
        logger.warn('composer: image add exceeds MAX_GALLERY_IMAGES', {
          prevCount,
          incomingCount,
          dropped: incomingCount - MAX_GALLERY_IMAGES,
        })
      }
      if (!prevMedia) {
        nextMedia = imagesToMediaVariant(action.images)
      } else if (prevMedia.type === 'images' || prevMedia.type === 'gallery') {
        nextMedia = imagesToMediaVariant([
          ...prevMedia.images,
          ...action.images,
        ])
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_update_image': {
      const prevMedia = state.embed.media
      if (prevMedia?.type === 'images' || prevMedia?.type === 'gallery') {
        const updatedImage = action.image
        const nextMedia = {
          ...prevMedia,
          images: prevMedia.images.map(img => {
            if (img.source.id === updatedImage.source.id) {
              return updatedImage
            }
            return img
          }),
        }
        return {
          ...state,
          embed: {
            ...state.embed,
            media: nextMedia,
          },
        }
      }
      return state
    }
    case 'embed_remove_image': {
      const prevMedia = state.embed.media
      let nextLabels = state.labels
      if (prevMedia?.type === 'images' || prevMedia?.type === 'gallery') {
        const removedImage = action.image
        const remainingImages = prevMedia.images.filter(img => {
          return img.source.id !== removedImage.source.id
        })
        let nextMedia: ImagesMedia | GalleryMedia | undefined
        if (remainingImages.length === 0) {
          nextMedia = undefined
          if (!state.embed.link) {
            nextLabels = []
          }
        } else {
          // Re-pick the variant so a gallery that shrinks to <=4 demotes
          // back to the legacy `app.bsky.embed.images` shape - keeps old
          // clients rendering it when possible.
          nextMedia = imagesToMediaVariant(remainingImages)
        }
        return {
          ...state,
          labels: nextLabels,
          embed: {
            ...state.embed,
            media: nextMedia,
          },
        }
      }
      return state
    }
    case 'embed_add_video': {
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (!prevMedia) {
        nextMedia = {
          type: 'video',
          video: createVideoState(
            action.asset,
            action.abortController,
            action.telemetry,
          ),
        }
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_update_video': {
      const videoAction = action.videoAction
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (prevMedia?.type === 'video') {
        nextMedia = {
          ...prevMedia,
          video: videoReducer(prevMedia.video, videoAction),
        }
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_remove_video': {
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (prevMedia?.type === 'video') {
        prevMedia.video.abortController.abort()
        nextMedia = undefined
      }
      let nextLabels = state.labels
      if (!state.embed.link) {
        nextLabels = []
      }
      return {
        ...state,
        labels: nextLabels,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_add_uri': {
      const prevQuote = state.embed.quote
      const prevLink = state.embed.link
      let nextQuote = prevQuote
      let nextLink = prevLink
      if (isBskyPostUrl(action.uri)) {
        if (!prevQuote) {
          nextQuote = {
            type: 'link',
            uri: action.uri,
          }
        }
      } else {
        if (!prevLink) {
          nextLink = {
            type: 'link',
            uri: action.uri,
          }
        }
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          quote: nextQuote,
          link: nextLink,
        },
      }
    }
    case 'embed_remove_link': {
      let nextLabels = state.labels
      if (!state.embed.media) {
        nextLabels = []
      }
      return {
        ...state,
        labels: nextLabels,
        embed: {
          ...state.embed,
          link: undefined,
        },
      }
    }
    case 'embed_remove_quote': {
      return {
        ...state,
        embed: {
          ...state.embed,
          quote: undefined,
        },
      }
    }
    case 'embed_add_gif': {
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (!prevMedia) {
        nextMedia = {
          type: 'gif',
          gif: action.gif,
          alt: '',
        }
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_update_gif': {
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (prevMedia?.type === 'gif') {
        nextMedia = {
          ...prevMedia,
          alt: action.alt,
        }
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
    case 'embed_remove_gif': {
      const prevMedia = state.embed.media
      let nextMedia = prevMedia
      if (prevMedia?.type === 'gif') {
        nextMedia = undefined
      }
      return {
        ...state,
        embed: {
          ...state.embed,
          media: nextMedia,
        },
      }
    }
  }
}

export function createComposerState({
  initText,
  initMention,
  initImageUris,
  initQuoteUri,
  initInteractionSettings,
}: {
  initText: string | undefined
  initMention: string | undefined
  initImageUris: ComposerOpts['imageUris']
  initQuoteUri: string | undefined
  /** The posting account's defaults, which may still be loading. */
  initInteractionSettings: AccountInteractionSettings
}): ComposerState {
  let media: ImagesMedia | GalleryMedia | undefined
  if (initImageUris?.length) {
    media = imagesToMediaVariant(createInitialImages(initImageUris))
  }
  let quote: Link | undefined
  if (initQuoteUri) {
    // TODO: Consider passing the app url directly.
    const path = postUriToRelativePath(initQuoteUri)
    if (path) {
      quote = {
        type: 'link',
        uri: toBskyAppUrl(path) as UriString,
      }
    }
  }
  const initRichText = new RichText({
    text: initText
      ? initText
      : initMention
        ? insertMentionAt(
            `@${initMention}`,
            initMention.length + 1,
            `${initMention}`,
          )
        : '',
  })

  let link: Link | undefined

  /**
   * `initText` atm is only used for compose intents, meaning share links from
   * external sources. If `initText` is defined, we want to extract links/posts
   * from `initText` and suggest them as embeds.
   *
   * This checks for posts separately from other types of links so that posts
   * can become quotes. The util `suggestLinkCardUri` is then applied to ensure
   * we suggest at most 1 of each.
   */
  if (initText) {
    initRichText.detectFacetsWithoutResolution()
    const detectedExtUris = new Map<string, LinkFacetMatch>()
    const detectedPostUris = new Map<string, LinkFacetMatch>()
    if (initRichText.facets) {
      for (const facet of initRichText.facets) {
        for (const feature of facet.features) {
          if (bsky.isType(app.bsky.richtext.facet.link, feature)) {
            if (isBskyPostUrl(feature.uri)) {
              detectedPostUris.set(feature.uri, {facet, rt: initRichText})
            } else {
              detectedExtUris.set(feature.uri, {facet, rt: initRichText})
            }
          }
        }
      }
    }
    const pastSuggestedUris = new Set<string>()
    const suggestedExtUri = suggestLinkCardUri(
      true,
      detectedExtUris,
      new Map(),
      pastSuggestedUris,
    )
    if (suggestedExtUri) {
      link = {
        type: 'link',
        uri: suggestedExtUri as UriString,
      }
    }
    const suggestedPostUri = suggestLinkCardUri(
      true,
      detectedPostUris,
      new Map(),
      pastSuggestedUris,
    )
    if (suggestedPostUri) {
      /*
       * `initQuote` is only populated via in-app user action, but we're being
       * future-defensive here.
       */
      if (!quote) {
        quote = {
          type: 'link',
          uri: suggestedPostUri as UriString,
        }
      }
    }
  } else if (initMention) {
    // highlight the mention
    initRichText.detectFacetsWithoutResolution()
  }

  const {account, settings} = initInteractionSettings
  const initOrigin: InteractionGateOrigin =
    settings.status === 'ready'
      ? {type: 'default', account}
      : {type: 'placeholder'}
  return {
    activePostIndex: 0,
    mutableNeedsFocusActive: false,
    isDirty: false,
    interactionSettingsOrigin: {threadgate: initOrigin, postgate: initOrigin},
    thread: {
      posts: [
        {
          id: nanoid(),
          richtext: initRichText,
          shortenedGraphemeLength: getShortenedLength(initRichText),
          labels: [],
          embed: {
            quote,
            media,
            link,
          },
        },
      ],
      ...createInteractionGates(
        settings.status === 'ready' ? settings.value : PLACEHOLDER_SETTINGS,
      ),
    },
  }
}

/**
 * The thread with `account`'s defaults for every reply or quote gate that was
 * neither chosen nor already follows them. Without the defaults (they could
 * not be read) such gates get no rules, rather than a placeholder or another
 * account's defaults.
 */
export function withDefaultGates(
  state: Pick<ComposerState, 'interactionSettingsOrigin'>,
  thread: ThreadDraft,
  account: DidString,
  settings: app.bsky.actor.defs.PostInteractionSettingsPref | undefined,
): ThreadDraft {
  const {threadgate, postgate} = state.interactionSettingsOrigin
  if (
    followsChoiceOrDefaults(threadgate, account) &&
    followsChoiceOrDefaults(postgate, account)
  ) {
    return thread
  }
  const defaults = createInteractionGates(settings ?? PLACEHOLDER_SETTINGS)
  return {
    ...thread,
    threadgate: followsChoiceOrDefaults(threadgate, account)
      ? thread.threadgate
      : defaults.threadgate,
    postgate: followsChoiceOrDefaults(postgate, account)
      ? thread.postgate
      : defaults.postgate,
  }
}

/** Whether a gate was chosen, or already follows `account`'s defaults. */
export function followsChoiceOrDefaults(
  origin: InteractionGateOrigin,
  account: DidString,
) {
  return (
    origin.type === 'chosen' ||
    (origin.type === 'default' && origin.account === account)
  )
}

/**
 * Shown until the posting account's defaults load, with a `placeholder`
 * origin: the defaults replace them when they arrive, and are awaited before
 * publishing or saving.
 */
const PLACEHOLDER_SETTINGS: app.bsky.actor.defs.PostInteractionSettingsPref = {}

/** The thread's reply and quote gates for an account's default settings. */
export function createInteractionGates(
  settings: app.bsky.actor.defs.PostInteractionSettingsPref,
): Pick<ThreadDraft, 'postgate' | 'threadgate'> {
  return {
    postgate: createPostgateRecord({
      post: '',
      embeddingRules: settings.postgateEmbeddingRules || [],
    }),
    threadgate: threadgateFromDraft(settings.threadgateAllowRules),
  }
}

/**
 * Reply settings as the composer holds them, from a draft's allow rules or an
 * account's default ones.
 */
export function threadgateFromDraft(
  threadgateAllow: app.bsky.draft.defs.Draft['threadgateAllow'],
): ThreadgateAllowUISetting[] {
  return threadgateRecordToAllowUISetting({
    $type: 'app.bsky.feed.threadgate',
    post: '' as AtUriString,
    createdAt: toDatetimeString(new Date()),
    allow: threadgateAllow,
  })
}

/**
 * Whether the list at `listUri` belongs to `account`. A list's URI names the
 * repo that holds it, which is its owner's.
 */
export function isListOwnedBy(listUri: string, account: DidString) {
  try {
    return new AtUri(listUri).host === account
  } catch {
    return false
  }
}

/**
 * Reply settings without the lists `account` does not own. A list rule names
 * the list in the published threadgate, so another account's list would tie
 * that account to the one posting. Lists owned by an account are all that its
 * settings dialog offers.
 *
 * When only such lists allowed replies, nobody can reply: dropping a rule
 * never lets more people reply than chosen.
 */
export function withoutOthersLists(
  threadgate: ThreadgateAllowUISetting[],
  account: DidString,
): {threadgate: ThreadgateAllowUISetting[]; removedListCount: number} {
  const kept = threadgate.filter(
    rule => rule.type !== 'list' || isListOwnedBy(rule.list, account),
  )
  const removedListCount = threadgate.length - kept.length
  if (removedListCount === 0) {
    return {threadgate, removedListCount}
  }
  return {
    threadgate: kept.length ? kept : [{type: 'nobody'}],
    removedListCount,
  }
}

function getShortenedLength(rt: RichText) {
  return shortenLinks(rt).graphemeLength
}
