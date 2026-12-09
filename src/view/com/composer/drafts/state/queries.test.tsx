import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook, waitFor} from '@testing-library/react-native'

import {useGetAccountClients} from '#/state/session'
import {
  composerReducer,
  type ComposerState,
  createComposerState,
} from '#/view/com/composer/state/composer'
import {app} from '#/lexicons'
import {composerStateToDraft} from './api'
import {logger} from './logger'
import {useSaveDraftMutation} from './queries'
import * as storage from './storage'

jest.unmock('multiformats/cid')
jest.mock('#/lib/async/timeout', () => ({
  timeout: () => Promise.resolve(),
}))
jest.mock('#/state/session', () => ({
  useGetAccountClients: jest.fn(),
  useSession: jest.fn(),
}))
jest.mock('#/analytics', () => ({useAnalytics: jest.fn()}))
jest.mock('#/analytics/identifiers', () => ({getDeviceId: () => 'device'}))
jest.mock('#/state/gallery', () => ({createInitialImages: jest.fn()}))
jest.mock('#/state/queries/postgate/util', () => ({
  createPostgateRecord: jest.fn(() => ({})),
}))
jest.mock('#/state/queries/threadgate', () => ({
  threadgateRecordToAllowUISetting: jest.fn(() => []),
}))
jest.mock('./api', () => ({composerStateToDraft: jest.fn()}))
jest.mock('./storage', () => ({
  mediaExists: jest.fn(() => false),
  saveMediaToLocal: jest.fn(() => Promise.resolve()),
  deleteMediaFromLocal: jest.fn(() => Promise.resolve()),
}))
jest.mock('./logger', () => ({
  logger: {debug: jest.fn(), error: jest.fn(), warn: jest.fn()},
}))

const draft: app.bsky.draft.defs.Draft = {
  $type: 'app.bsky.draft.defs#draft',
  posts: [
    {$type: 'app.bsky.draft.defs#draftPost', text: 'hello', labels: undefined},
  ],
  postgateEmbeddingRules: undefined,
}
const savedView = {
  id: 'saved-draft',
  draft: JSON.parse(JSON.stringify(draft)),
}
const composerState = {} as ComposerState
const ACCOUNT_DID = 'did:plc:alice'
const OTHER_DID = 'did:plc:bob'

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity},
    },
  })
  const read = jest.fn().mockResolvedValue({drafts: [savedView]})
  const write = jest.fn().mockResolvedValue({id: savedView.id})
  const call = jest.fn((method: unknown) =>
    method === app.bsky.draft.getDrafts ? read() : write(),
  )
  const otherCall = jest.fn((method: unknown) =>
    Promise.resolve(
      method === app.bsky.draft.getDrafts
        ? {drafts: [{id: 'moved-draft', draft}]}
        : {id: 'moved-draft'},
    ),
  )
  jest.mocked(useGetAccountClients).mockReturnValue(did =>
    Promise.resolve({
      did,
      appviewClient: {call: did === OTHER_DID ? otherCall : call},
      chatClient: {},
      pdsClient: {},
    } as never),
  )
  jest.mocked(composerStateToDraft).mockResolvedValue({
    draft,
    localRefPaths: new Map(),
    imageLocalRefPaths: new Map(),
  })
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries')
  function wrapper({children}: {children: React.ReactNode}) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
  }
  const hook = renderHook(() => useSaveDraftMutation(), {wrapper})
  return {hook, read, write, call, otherCall, invalidate, queryClient}
}

beforeEach(() => jest.clearAllMocks())

it('waits for a newly created draft before invalidating the list', async () => {
  const {hook, read, write, invalidate} = setup()
  let finishRead!: (value: {drafts: (typeof savedView)[]}) => void
  read.mockResolvedValueOnce({drafts: []}).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finishRead = resolve
      }),
  )
  let save!: ReturnType<typeof hook.result.current.mutateAsync>
  act(() => {
    save = hook.result.current.mutateAsync({
      composerState,
      accountDid: ACCOUNT_DID,
    })
  })
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(hook.result.current.isPending).toBe(true)
  expect(invalidate).not.toHaveBeenCalled()

  await act(async () => {
    finishRead({drafts: [savedView]})
    await expect(save).resolves.toMatchObject({draftId: savedView.id})
  })
  expect(write).toHaveBeenCalledTimes(1)
  expect(invalidate).toHaveBeenCalledWith({queryKey: ['drafts']})
})

it('waits for the updated contents rather than accepting an existing draft ID', async () => {
  const {hook, read, call} = setup()
  read.mockResolvedValueOnce({
    drafts: [{...savedView, draft: {...draft, posts: [{text: 'old text'}]}}],
  })
  await act(async () => {
    await expect(
      hook.result.current.mutateAsync({
        composerState,
        existingDraftId: savedView.id,
        accountDid: ACCOUNT_DID,
      }),
    ).resolves.toMatchObject({moved: false})
  })
  expect(call).toHaveBeenCalledWith(app.bsky.draft.updateDraft, {
    draft: {id: savedView.id, draft},
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(logger.warn).not.toHaveBeenCalled()
})

it('retries a transient read failure without repeating the write', async () => {
  const {hook, read, write} = setup()
  read.mockRejectedValueOnce(new Error('Temporary read failure'))
  await act(() =>
    hook.result.current.mutateAsync({composerState, accountDid: ACCOUNT_DID}),
  )
  expect(read).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(1)
  expect(logger.warn).not.toHaveBeenCalled()
})

it.each(['missing', 'error'])(
  'bounds polling when reads keep returning %s',
  async failure => {
    const {hook, read, write, invalidate} = setup()
    if (failure === 'missing') {
      read.mockResolvedValue({drafts: []})
    } else {
      read.mockRejectedValue(new Error('Draft list unavailable'))
    }
    await act(async () => {
      await expect(
        hook.result.current.mutateAsync({
          composerState,
          accountDid: ACCOUNT_DID,
        }),
      ).resolves.toMatchObject({draftId: savedView.id})
    })
    expect(read).toHaveBeenCalledTimes(5)
    expect(write).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      'Saved draft not yet visible in drafts list',
      {draftId: savedView.id},
    )
    expect(invalidate).toHaveBeenCalledWith({queryKey: ['drafts']})
  },
)

it('does not poll when the write fails', async () => {
  const {hook, read, write, invalidate} = setup()
  write.mockRejectedValue(new Error('Save failed'))
  await act(async () => {
    await expect(
      hook.result.current.mutateAsync({composerState, accountDid: ACCOUNT_DID}),
    ).rejects.toThrow('Save failed')
  })
  expect(read).not.toHaveBeenCalled()
  expect(invalidate).not.toHaveBeenCalled()
})

it('deletes the media copies of an earlier save of a new draft', async () => {
  const {hook} = setup()
  let state = createComposerState({
    initText: undefined,
    initMention: undefined,
    initImageUris: undefined,
    initQuoteUri: undefined,
    initInteractionSettings: {
      account: ACCOUNT_DID,
      settings: {status: 'loading'},
    },
  })

  /*
   * Images in a never-loaded draft have no localRefPath, so every save
   * copies them under fresh refs.
   */
  jest.mocked(composerStateToDraft).mockResolvedValueOnce({
    draft,
    localRefPaths: new Map([['image:first', '/cache/photo.jpg']]),
    imageLocalRefPaths: new Map(),
  })
  const first = await act(() =>
    hook.result.current.mutateAsync({
      composerState: state,
      accountDid: ACCOUNT_DID,
    }),
  )
  state = composerReducer(state, {
    type: 'mark_saved',
    draftId: first.draftId,
    draftAccountDid: first.accountDid,
    localRefs: new Set(first.localRefPaths.keys()),
  })

  jest.mocked(composerStateToDraft).mockResolvedValueOnce({
    draft,
    localRefPaths: new Map([['image:second', '/cache/photo.jpg']]),
    imageLocalRefPaths: new Map(),
  })
  await act(() =>
    hook.result.current.mutateAsync({
      composerState: state,
      existingDraftId: state.draftId,
      accountDid: ACCOUNT_DID,
    }),
  )

  expect(storage.saveMediaToLocal).toHaveBeenCalledWith(
    'image:second',
    '/cache/photo.jpg',
  )
  expect(storage.deleteMediaFromLocal).toHaveBeenCalledTimes(1)
  expect(storage.deleteMediaFromLocal).toHaveBeenCalledWith('image:first')
})

it('deletes the media copies of a new draft once it moved to another account', async () => {
  const {hook, call} = setup()
  let state = createComposerState({
    initText: undefined,
    initMention: undefined,
    initImageUris: undefined,
    initQuoteUri: undefined,
    initInteractionSettings: {
      account: ACCOUNT_DID,
      settings: {status: 'loading'},
    },
  })
  jest.mocked(composerStateToDraft).mockResolvedValueOnce({
    draft,
    localRefPaths: new Map([['image:first', '/cache/photo.jpg']]),
    imageLocalRefPaths: new Map([['photo', 'image:first']]),
  })
  const first = await act(() =>
    hook.result.current.mutateAsync({
      composerState: state,
      accountDid: ACCOUNT_DID,
    }),
  )
  state = composerReducer(state, {
    type: 'mark_saved',
    draftId: first.draftId,
    draftAccountDid: first.accountDid,
    localRefs: new Set(first.localRefPaths.keys()),
  })

  // Saved again after choosing another account to post as.
  jest.mocked(composerStateToDraft).mockResolvedValueOnce({
    draft,
    localRefPaths: new Map([['image:moved', '/drafts/image:first']]),
    imageLocalRefPaths: new Map([['photo', 'image:moved']]),
  })
  const moved = await act(() =>
    hook.result.current.mutateAsync({
      composerState: state,
      existingDraftId: state.draftId,
      existingDraftAccountDid: state.draftAccountDid,
      accountDid: OTHER_DID,
    }),
  )
  state = composerReducer(state, {
    type: 'mark_saved',
    draftId: moved.draftId,
    draftAccountDid: moved.accountDid,
    localRefs: new Set(moved.localRefPaths.keys()),
    moved: {
      imageLocalRefPaths: moved.imageLocalRefPaths,
      copiedPaths: new Map(),
      loadedMedia: new Map(),
    },
  })

  expect(call).toHaveBeenCalledWith(app.bsky.draft.deleteDraft, {
    id: first.draftId,
  })
  // The first save's copy goes with the draft it belonged to.
  expect(jest.mocked(storage.deleteMediaFromLocal).mock.calls).toEqual([
    ['image:first'],
  ])
  // Publishing now deletes the moved draft's own copy.
  expect(state.draftAccountDid).toBe(OTHER_DID)
  expect(state.originalLocalRefs).toEqual(new Set(['image:moved']))
})

it('moves a draft saved for a different account than the one holding it', async () => {
  const {hook, call, otherCall} = setup()
  await act(async () => {
    await expect(
      hook.result.current.mutateAsync({
        composerState,
        existingDraftId: savedView.id,
        existingDraftAccountDid: ACCOUNT_DID,
        accountDid: OTHER_DID,
      }),
    ).resolves.toMatchObject({
      draftId: 'moved-draft',
      accountDid: OTHER_DID,
      moved: true,
    })
  })
  expect(otherCall).toHaveBeenCalledWith(app.bsky.draft.createDraft, {draft})
  expect(call).toHaveBeenCalledWith(app.bsky.draft.deleteDraft, {
    id: savedView.id,
  })
  expect(call).not.toHaveBeenCalledWith(
    app.bsky.draft.updateDraft,
    expect.anything(),
  )
})

describe('local media', () => {
  const loaded = {
    ...composerState,
    originalLocalRefs: new Set(['image:old', 'video:old']),
  } as ComposerState

  function saveWith(
    localRefPaths: Map<string, string>,
    args: Partial<
      Parameters<ReturnType<typeof useSaveDraftMutation>['mutateAsync']>[0]
    >,
  ) {
    const ctx = setup()
    jest.mocked(composerStateToDraft).mockResolvedValue({
      draft,
      localRefPaths,
      imageLocalRefPaths: new Map(),
    })
    return {
      ...ctx,
      save: () =>
        act(() =>
          ctx.hook.result.current.mutateAsync({
            composerState: loaded,
            existingDraftId: savedView.id,
            existingDraftAccountDid: ACCOUNT_DID,
            accountDid: ACCOUNT_DID,
            ...args,
          }),
        ),
    }
  }

  it('deletes only media an updated draft no longer uses', async () => {
    const {save} = saveWith(new Map([['image:old', '/cache/a.jpg']]), {})
    await save()
    expect(composerStateToDraft).toHaveBeenCalledWith(
      expect.anything(),
      loaded,
      {freshLocalRefs: false},
    )
    expect(storage.deleteMediaFromLocal).toHaveBeenCalledTimes(1)
    expect(storage.deleteMediaFromLocal).toHaveBeenCalledWith('video:old')
  })

  it('gives a moved draft its own copies, then releases the originals', async () => {
    const {save, call} = saveWith(
      new Map([
        ['image:new', '/drafts/image:old'],
        ['video:new', '/drafts/video:old'],
      ]),
      {accountDid: OTHER_DID},
    )
    await save()
    expect(composerStateToDraft).toHaveBeenCalledWith(
      expect.anything(),
      loaded,
      {freshLocalRefs: true},
    )
    expect(call).toHaveBeenCalledWith(app.bsky.draft.deleteDraft, {
      id: savedView.id,
    })
    expect(storage.saveMediaToLocal).toHaveBeenCalledWith(
      'image:new',
      '/drafts/image:old',
    )
    expect(storage.saveMediaToLocal).toHaveBeenCalledWith(
      'video:new',
      '/drafts/video:old',
    )
    expect(jest.mocked(storage.deleteMediaFromLocal).mock.calls).toEqual([
      ['image:old'],
      ['video:old'],
    ])
    // Copies are made before the originals go.
    expect(
      Math.max(
        ...jest.mocked(storage.saveMediaToLocal).mock.invocationCallOrder,
      ),
    ).toBeLessThan(
      Math.min(
        ...jest.mocked(storage.deleteMediaFromLocal).mock.invocationCallOrder,
      ),
    )
  })

  it('keeps the original media while the draft it moved from remains', async () => {
    const {save, write} = saveWith(
      new Map([['image:new', '/drafts/image:old']]),
      {accountDid: OTHER_DID},
    )
    write.mockRejectedValue(new Error('delete failed'))
    await save()
    expect(storage.saveMediaToLocal).toHaveBeenCalledWith(
      'image:new',
      '/drafts/image:old',
    )
    expect(storage.deleteMediaFromLocal).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'Could not remove a moved draft from its previous account',
      expect.anything(),
    )
  })
})
