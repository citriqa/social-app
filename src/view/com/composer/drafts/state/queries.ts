import {type Client, lexEquals, lexToJson} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'

import {until} from '#/lib/async/until'
import {isNetworkError} from '#/lib/strings/errors'
import {matchXrpcError} from '#/lib/xrpc-error'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {createViewerQueryKey} from '#/state/queries/util'
import {useGetAccountClients, useSession} from '#/state/session'
import {type ComposerState} from '#/view/com/composer/state/composer'
import {useAnalytics} from '#/analytics'
import {getDeviceId} from '#/analytics/identifiers'
import {app} from '#/lexicons'
import * as bsky from '#/types/bsky'
import {composerStateToDraft, draftViewToSummary} from './api'
import {logger} from './logger'
import * as storage from './storage'

const DRAFTS_QUERY_KEY_ROOT = 'drafts'
/** Every account's drafts lists. */
const DRAFTS_QUERY_KEY = [DRAFTS_QUERY_KEY_ROOT]

/**
 * Hook to list all drafts for the current account
 */
export function useDraftsQuery() {
  // oxlint-disable-next-line bsky-internal/require-named-account -- the drafts list shown is the current account's
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const ax = useAnalytics()
  // The composer only opens with a session.
  const did = currentAccount!.did

  return useInfiniteQuery({
    queryKey: createViewerQueryKey(DRAFTS_QUERY_KEY_ROOT, {viewer: did}),
    queryFn: async ({pageParam}) => {
      // Ensure media cache is populated before checking which media exists
      await storage.ensureMediaCachePopulated()
      const {appviewClient: client} = await getAccountClients(did)
      const data = await client.call(app.bsky.draft.getDrafts, {
        cursor: pageParam,
      })
      return {
        cursor: data.cursor,
        drafts: data.drafts.map(view =>
          draftViewToSummary({
            view,
            analytics: ax,
          }),
        ),
      }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.cursor || undefined,
  })
}

/**
 * Load a draft's local media for editing.
 * Takes the full Draft object (from DraftSummary) to avoid re-fetching.
 */
export async function loadDraftMedia(
  draft: app.bsky.draft.defs.Draft,
): Promise<{
  loadedMedia: Map<string, string>
}> {
  // Load local media files
  const loadedMedia = new Map<string, string>()

  // can't load media from another device
  if (draft.deviceId && draft.deviceId !== getDeviceId()) {
    return {loadedMedia}
  }

  for (const post of draft.posts) {
    // Load images
    if (post.embedImages) {
      for (const img of post.embedImages) {
        try {
          const url = await storage.loadMediaFromLocal(img.localRef.path)
          loadedMedia.set(img.localRef.path, url)
        } catch (e: any) {
          logger.error('Failed to load draft image', {
            path: img.localRef.path,
            safeMessage: e.message,
          })
        }
      }
    }
    // Load gallery
    if (post.embedGallery) {
      for (const item of post.embedGallery.items) {
        if (!bsky.isType(app.bsky.draft.defs.draftEmbedImage, item)) continue
        try {
          const url = await storage.loadMediaFromLocal(item.localRef.path)
          loadedMedia.set(item.localRef.path, url)
        } catch (e) {
          logger.error('Failed to load draft gallery image', {
            path: item.localRef.path,
            safeMessage: e instanceof Error ? e.message : String(e),
          })
        }
      }
    }
    // Load videos
    if (post.embedVideos) {
      for (const vid of post.embedVideos) {
        try {
          const url = await storage.loadMediaFromLocal(vid.localRef.path)
          loadedMedia.set(vid.localRef.path, url)
        } catch (e: any) {
          logger.error('Failed to load draft video', {
            path: vid.localRef.path,
            safeMessage: e.message,
          })
        }
      }
    }
  }

  return {loadedMedia}
}

/**
 * Hook to save a draft.
 *
 * IMPORTANT: Network operations happen first in mutationFn.
 * Local storage operations (save new media, delete orphaned media) happen in onSuccess.
 * This ensures we don't lose data if the network request fails.
 */
export function useSaveDraftMutation() {
  const getAccountClients = useGetAccountClients()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      composerState,
      existingDraftId,
      accountDid,
      existingDraftAccountDid = accountDid,
    }: {
      composerState: ComposerState
      existingDraftId?: string
      /**
       * The account the post will be published as, whose drafts hold it. A
       * draft held by another account's drafts moves here.
       */
      accountDid: DidString
      /** The account whose drafts hold the existing draft, if not `accountDid`. */
      existingDraftAccountDid?: DidString
    }): Promise<{
      draftId: string
      accountDid: DidString
      /** Whether the draft moved here from another account's drafts. */
      moved: boolean
      draft: app.bsky.draft.defs.Draft
      localRefPaths: Map<string, string>
      /** The localRef path each image was saved under, by its source ID. */
      imageLocalRefPaths: Map<string, string>
      /**
       * Local media files no draft refers to any longer, deleted once the new
       * ones are saved.
       */
      releasedLocalRefs: Set<string>
      client: Client
    }> => {
      const {appviewClient: client, chatClient} =
        await getAccountClients(accountDid)
      const isMove = !!existingDraftId && existingDraftAccountDid !== accountDid
      /*
       * A moved draft gets its own copies of its media. Should removing it
       * from the account it left fail, that copy still refers to the
       * original files, and deleting or publishing either draft deletes the
       * files of its own.
       */
      const {
        draft: apiDraft,
        localRefPaths,
        imageLocalRefPaths,
      } = await composerStateToDraft(
        {appviewClient: client, chatClient},
        composerState,
        {freshLocalRefs: isMove},
      )
      const draft = apiDraft
      const originalLocalRefs = composerState.originalLocalRefs ?? new Set()

      logger.debug('saving draft', {
        existingDraftId,
        localRefPathCount: localRefPaths.size,
        originalLocalRefCount: composerState.originalLocalRefs?.size ?? 0,
      })

      // 1. NETWORK FIRST - Update/create server draft
      let draftId: string
      /*
       * Once the draft that loaded them is gone or updated, its media files
       * that the saved draft does not use are no longer needed.
       */
      let releasedLocalRefs = new Set<string>()
      if (existingDraftId && !isMove) {
        // Update existing draft
        logger.debug('updating existing draft on server', {
          draftId: existingDraftId,
        })
        await client.call(app.bsky.draft.updateDraft, {
          draft: {
            id: existingDraftId,
            draft,
          },
        })
        draftId = existingDraftId
        releasedLocalRefs = new Set(
          [...originalLocalRefs].filter(ref => !localRefPaths.has(ref)),
        )
      } else {
        // Create new draft
        logger.debug('creating new draft on server')
        const data = await client.call(app.bsky.draft.createDraft, {draft})
        draftId = data.id
        logger.debug('created new draft', {draftId})

        if (
          isMove &&
          (await removeMovedDraft(
            getAccountClients,
            existingDraftAccountDid,
            existingDraftId,
          ))
        ) {
          // Every file of the moved draft was copied under a new path.
          releasedLocalRefs = new Set(originalLocalRefs)
        }
      }

      // Return data needed for onSuccess
      return {
        draftId,
        accountDid,
        moved: isMove,
        draft,
        localRefPaths,
        imageLocalRefPaths,
        releasedLocalRefs,
        client,
      }
    },
    onSuccess: async ({
      draftId,
      draft,
      localRefPaths,
      releasedLocalRefs,
      client,
    }) => {
      // 2. LOCAL STORAGE ONLY AFTER NETWORK SUCCEEDS
      logger.debug('network save succeeded, processing local storage', {
        draftId,
      })

      // Save new/changed media files
      for (const [localRefPath, sourcePath] of localRefPaths) {
        // Only save if this media doesn't already exist (reusing localRefPath)
        if (!storage.mediaExists(localRefPath)) {
          logger.debug('saving new media file', {localRefPath})
          await storage.saveMediaToLocal(localRefPath, sourcePath)
        } else {
          logger.debug('skipping existing media file', {localRefPath})
        }
      }

      // Delete orphaned media
      for (const oldRef of releasedLocalRefs) {
        logger.debug('deleting orphaned media file', {localRefPath: oldRef})
        await storage.deleteMediaFromLocal(oldRef)
      }

      /*
       * Saves are acknowledged before the drafts index catches up. For edits,
       * finding the ID alone can still return the previous contents. Normalize
       * optional fields the same way as the JSON sent to the server.
       */
      const expectedDraft = lexToJson(draft)
      const didObserveSave = await until(
        5,
        1e3,
        data =>
          data?.drafts.some(
            view =>
              view.id === draftId &&
              lexEquals(lexToJson(view.draft), expectedDraft),
          ) ?? false,
        () => client.call(app.bsky.draft.getDrafts, {limit: 100}),
      )
      if (!didObserveSave) {
        /*
         * The write already succeeded. Failing the mutation here would invite
         * retrying a create and saving a duplicate draft.
         */
        logger.warn('Saved draft not yet visible in drafts list', {draftId})
      }

      await queryClient.invalidateQueries({queryKey: DRAFTS_QUERY_KEY})
    },
    onError: error => {
      // Check for draft limit error
      if (matchXrpcError(error, app.bsky.draft.createDraft)) {
        logger.error('Draft limit reached', {safeMessage: error.message})
        // Error will be handled by caller
      } else if (!isNetworkError(error)) {
        logger.error('Could not create draft (reason unknown)', {
          safeMessage: error.message,
        })
      }
    },
  })
}

/**
 * Hook to delete a draft.
 * Takes the full draft data to avoid re-fetching for media cleanup.
 */
export function useDeleteDraftMutation() {
  // oxlint-disable-next-line bsky-internal/require-named-account -- drafts are deleted from the list shown, the current account's
  const {currentAccount} = useSession()
  const getAccountClients = useGetAccountClients()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      draftId,
    }: {
      draftId: string
      draft: app.bsky.draft.defs.Draft
    }) => {
      // The drafts list, and so any draft deleted from it, is the current account's.
      const {appviewClient: client} = await getAccountClients(
        currentAccount!.did,
      )
      // Delete from server first - if this fails, we keep local media for retry
      await client.call(app.bsky.draft.deleteDraft, {id: draftId})
    },
    onSuccess: async (_, {draft}) => {
      // Only delete local media after server deletion succeeds
      for (const post of draft.posts) {
        if (post.embedImages) {
          for (const img of post.embedImages) {
            await storage.deleteMediaFromLocal(img.localRef.path)
          }
        }
        if (post.embedGallery) {
          for (const item of post.embedGallery.items) {
            if (!bsky.isType(app.bsky.draft.defs.draftEmbedImage, item))
              continue
            await storage.deleteMediaFromLocal(item.localRef.path)
          }
        }
        if (post.embedVideos) {
          for (const vid of post.embedVideos) {
            await storage.deleteMediaFromLocal(vid.localRef.path)
          }
        }
      }
      queryClient.invalidateQueries({queryKey: DRAFTS_QUERY_KEY})
    },
  })
}

/**
 * Hook to clean up a draft after it has been published.
 * Deletes the draft from server and all associated local media.
 * Takes draftId and originalLocalRefs from composer state.
 */
export function useCleanupPublishedDraftMutation() {
  const getAccountClients = useGetAccountClients()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      draftId,
      accountDid,
      originalLocalRefs,
    }: {
      draftId: string
      /** The account whose drafts hold the draft. */
      accountDid: DidString
      originalLocalRefs: Set<string>
    }) => {
      const {appviewClient: client} = await getAccountClients(accountDid)
      logger.debug('cleaning up published draft', {
        draftId,
        mediaFileCount: originalLocalRefs.size,
      })
      // Delete from server first
      await client.call(app.bsky.draft.deleteDraft, {
        id: draftId,
      })
      logger.debug('deleted draft from server', {draftId})
    },
    onSuccess: async (_, {originalLocalRefs}) => {
      // Delete all local media files for this draft
      for (const localRef of originalLocalRefs) {
        logger.debug('deleting media file after publish', {
          localRefPath: localRef,
        })
        await storage.deleteMediaFromLocal(localRef)
      }
      queryClient.invalidateQueries({queryKey: DRAFTS_QUERY_KEY})
      logger.debug('cleanup after publish complete')
    },
    onError: error => {
      // Log but don't throw - the post was already published successfully
      logger.warn('Failed to clean up published draft', {
        safeMessage: error instanceof Error ? error.message : String(error),
      })
    },
  })
}

/**
 * Delete a draft from the account it was moved away from, and say whether it
 * was. The draft is already saved under its new account, so a failure here
 * leaves a stale copy, with its media, rather than losing anything, and is not
 * worth failing the save over.
 */
async function removeMovedDraft(
  getAccountClients: GetAccountClients,
  accountDid: DidString,
  draftId: string,
): Promise<boolean> {
  try {
    const {appviewClient} = await getAccountClients(accountDid)
    await appviewClient.call(app.bsky.draft.deleteDraft, {id: draftId})
    return true
  } catch (e) {
    logger.warn('Could not remove a moved draft from its previous account', {
      safeMessage: e instanceof Error ? e.message : String(e),
    })
    return false
  }
}
