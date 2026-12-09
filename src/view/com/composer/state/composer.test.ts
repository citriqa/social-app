import {type ComposerImage} from '#/state/gallery'
import {createPostgateRecord} from '#/state/queries/postgate/util'
import {threadgateRecordToAllowUISetting} from '#/state/queries/threadgate'
import {type app} from '#/lexicons'
import {
  composerReducer,
  type ComposerState,
  createComposerState,
  isListOwnedBy,
  withDefaultGates,
  withoutOthersLists,
} from './composer'
import {type VideoState} from './video'

jest.mock('#/state/gallery', () => ({
  createInitialImages: jest.fn(),
}))
jest.mock('#/logger', () => ({
  logger: {
    warn: jest.fn(),
  },
}))
jest.mock('#/state/queries/postgate/util', () => ({
  createPostgateRecord: jest.fn(() => ({})),
}))
jest.mock('#/state/queries/threadgate', () => ({
  threadgateRecordToAllowUISetting: jest.fn(() => []),
}))

const ALICE = 'did:plc:alice' as const
const BOB = 'did:plc:bob' as const
const LOADING_DEFAULTS = {
  account: ALICE,
  settings: {status: 'loading'},
} as const

function createState() {
  return createComposerState({
    initText: undefined,
    initMention: undefined,
    initImageUris: undefined,
    initQuoteUri: undefined,
    initInteractionSettings: LOADING_DEFAULTS,
  })
}

describe('composerReducer', () => {
  describe('add_post', () => {
    it('selects the appended post and requests focus', () => {
      const state = createState()

      const nextState = composerReducer(state, {type: 'add_post'})

      expect(nextState.thread.posts).toHaveLength(2)
      expect(nextState.activePostIndex).toBe(1)
      expect(nextState.mutableNeedsFocusActive).toBe(true)
    })

    it('selects a post inserted in the middle of a thread', () => {
      let state = createState()
      state = composerReducer(state, {type: 'add_post'})
      state = composerReducer(state, {type: 'add_post'})

      const lastPostId = state.thread.posts[2].id
      state = composerReducer(state, {
        type: 'focus_post',
        postId: state.thread.posts[0].id,
      })

      const nextState = composerReducer(state, {type: 'add_post'})

      expect(nextState.thread.posts).toHaveLength(4)
      expect(nextState.activePostIndex).toBe(1)
      expect(nextState.thread.posts[2].id).not.toBe(lastPostId)
      expect(nextState.thread.posts[3].id).toBe(lastPostId)
      expect(nextState.mutableNeedsFocusActive).toBe(true)
    })
  })
})

describe('createComposerState', () => {
  const quoteUri = 'at://did:plc:alice/app.bsky.feed.post/3kquote'

  it('quotes the post at initQuoteUri', () => {
    const state = createComposerState({
      initText: undefined,
      initMention: undefined,
      initImageUris: undefined,
      initQuoteUri: quoteUri,
      initInteractionSettings: LOADING_DEFAULTS,
    })

    expect(state.thread.posts[0].embed.quote).toEqual({
      type: 'link',
      uri: 'https://bsky.app/profile/did:plc:alice/post/3kquote',
    })
  })

  it('prefers initQuoteUri over a post link in initText', () => {
    const state = createComposerState({
      initText: 'look https://bsky.app/profile/bob.test/post/3kother',
      initMention: undefined,
      initImageUris: undefined,
      initQuoteUri: quoteUri,
      initInteractionSettings: LOADING_DEFAULTS,
    })

    expect(state.thread.posts[0].embed.quote?.uri).toBe(
      'https://bsky.app/profile/did:plc:alice/post/3kquote',
    )
  })
})

describe('default interaction settings', () => {
  const followersOnly = {
    threadgateAllowRules: [{$type: 'app.bsky.feed.threadgate#followerRule'}],
    postgateEmbeddingRules: [],
  } as unknown as app.bsky.actor.defs.PostInteractionSettingsPref
  const nobody = {
    threadgateAllowRules: [],
    postgateEmbeddingRules: [{$type: 'app.bsky.feed.postgate#disableRule'}],
  } as unknown as app.bsky.actor.defs.PostInteractionSettingsPref

  beforeEach(() => {
    // Echo the inputs so the tests can tell which account's defaults applied.
    jest
      .mocked(createPostgateRecord)
      .mockImplementation(({embeddingRules}) => ({embeddingRules}) as never)
    jest
      .mocked(threadgateRecordToAllowUISetting)
      .mockImplementation(record => (record?.allow ?? []) as never)
  })

  it('follow the posting account until settings are chosen', () => {
    let state = createState()

    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: ALICE,
      settings: followersOnly,
    })
    expect(state.thread.threadgate).toEqual(followersOnly.threadgateAllowRules)

    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: BOB,
      settings: nobody,
    })
    expect(state.thread.threadgate).toEqual([])
    expect(state.thread.postgate.embeddingRules).toEqual(
      nobody.postgateEmbeddingRules,
    )
    expect(state.interactionSettingsOrigin.postgate).toEqual({
      type: 'default',
      account: BOB,
    })
    expect(state.isDirty).toBe(false)
  })

  it('keep a chosen reply setting, while quotes still follow the defaults', () => {
    let state = composerReducer(createState(), {
      type: 'update_threadgate',
      threadgate: [{type: 'mention'}],
    })

    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: BOB,
      settings: nobody,
    })

    expect(state.thread.threadgate).toEqual([{type: 'mention'}])
    expect(state.thread.postgate.embeddingRules).toEqual(
      nobody.postgateEmbeddingRules,
    )
    expect(state.interactionSettingsOrigin).toEqual({
      threadgate: {type: 'chosen'},
      postgate: {type: 'default', account: BOB},
    })
  })

  it('never replace the settings of a restored draft', () => {
    let state = composerReducer(createState(), {
      type: 'restore_from_draft',
      draftId: 'draft',
      draftAccountDid: ALICE,
      posts: createState().thread.posts,
      threadgateAllow: [{$type: 'app.bsky.feed.threadgate#mentionRule'}],
      postgateEmbeddingRules: [],
      loadedMedia: new Map(),
      originalLocalRefs: new Set(),
    })

    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: ALICE,
      settings: followersOnly,
    })

    expect(state.thread.threadgate).toEqual([
      {$type: 'app.bsky.feed.threadgate#mentionRule'},
    ])
  })

  it('are both chosen when the settings dialog is saved', () => {
    let state = composerReducer(createState(), {
      type: 'update_threadgate',
      threadgate: [{type: 'following'}],
    })

    state = composerReducer(state, {type: 'choose_interaction_settings'})
    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: ALICE,
      settings: nobody,
    })

    expect(state.interactionSettingsOrigin).toEqual({
      threadgate: {type: 'chosen'},
      postgate: {type: 'chosen'},
    })
    expect(state.thread.postgate.embeddingRules).not.toEqual(
      nobody.postgateEmbeddingRules,
    )
  })

  it('leave a draft clean when the dialog is saved with them already chosen', () => {
    const state = composerReducer(
      {...createState(), draftId: 'draft'},
      {type: 'update_threadgate', threadgate: [{type: 'following'}]},
    )
    const saved = composerReducer(
      {
        ...state,
        isDirty: false,
        interactionSettingsOrigin: {
          threadgate: {type: 'chosen'},
          postgate: {type: 'chosen'},
        },
      },
      {type: 'choose_interaction_settings'},
    )

    expect(saved.isDirty).toBe(false)
  })

  it('resolve gates that follow the defaults, and only those', () => {
    let state = composerReducer(createState(), {
      type: 'update_threadgate',
      threadgate: [{type: 'mention'}],
    })
    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: ALICE,
      settings: followersOnly,
    })

    // Bob is posting; Alice's defaults don't apply to the quote setting.
    const thread = withDefaultGates(state, state.thread, BOB, nobody)
    expect(thread.threadgate).toEqual([{type: 'mention'}])
    expect(thread.postgate.embeddingRules).toEqual(
      nobody.postgateEmbeddingRules,
    )

    // Without Bob's defaults, the quote setting gets no rules.
    expect(
      withDefaultGates(state, state.thread, BOB, undefined).postgate
        .embeddingRules,
    ).toEqual([])
    expect(withDefaultGates(state, state.thread, ALICE, undefined)).toBe(
      state.thread,
    )
  })

  it('follow the defaults again after the composer is cleared', () => {
    let state = composerReducer(createState(), {
      type: 'update_threadgate',
      threadgate: [{type: 'mention'}],
    })
    state = composerReducer(state, {
      type: 'clear',
      initInteractionSettings: LOADING_DEFAULTS,
    })

    state = composerReducer(state, {
      type: 'apply_default_interaction_settings',
      account: ALICE,
      settings: followersOnly,
    })

    expect(state.thread.threadgate).toEqual(followersOnly.threadgateAllowRules)
  })
})

describe('lists in reply settings', () => {
  const ALICE_LIST = `at://${ALICE}/app.bsky.graph.list/1` as const
  const BOB_LIST = `at://${BOB}/app.bsky.graph.list/1` as const

  beforeEach(() => {
    jest
      .mocked(threadgateRecordToAllowUISetting)
      .mockImplementation(
        record =>
          (record?.allow ?? []).map(rule =>
            'list' in rule
              ? {type: 'list', list: rule.list}
              : {type: 'mention'},
          ) as never,
      )
  })

  it('belong to the account that holds them', () => {
    expect(isListOwnedBy(ALICE_LIST, ALICE)).toBe(true)
    expect(isListOwnedBy(ALICE_LIST, BOB)).toBe(false)
    expect(isListOwnedBy('not a uri', ALICE)).toBe(false)
  })

  it('drop only lists the account does not own', () => {
    expect(
      withoutOthersLists(
        [
          {type: 'mention'},
          {type: 'list', list: ALICE_LIST},
          {type: 'list', list: BOB_LIST},
        ],
        BOB,
      ),
    ).toEqual({
      threadgate: [{type: 'mention'}, {type: 'list', list: BOB_LIST}],
      removedListCount: 1,
    })
  })

  it('let nobody reply when only dropped lists could', () => {
    expect(withoutOthersLists([{type: 'list', list: ALICE_LIST}], BOB)).toEqual(
      {threadgate: [{type: 'nobody'}], removedListCount: 1},
    )
  })

  it('are dropped from chosen settings, which otherwise stay', () => {
    let state = composerReducer(createState(), {
      type: 'update_threadgate',
      threadgate: [{type: 'following'}, {type: 'list', list: ALICE_LIST}],
    })

    state = composerReducer(state, {
      type: 'drop_others_lists_from_chosen_threadgate',
      account: BOB,
    })

    expect(state.thread.threadgate).toEqual([{type: 'following'}])
    expect(state.interactionSettingsOrigin.threadgate).toEqual({type: 'chosen'})
  })

  it('are left in settings that were not chosen', () => {
    const state = createState()
    state.thread.threadgate = [{type: 'list', list: ALICE_LIST}]

    expect(
      composerReducer(state, {
        type: 'drop_others_lists_from_chosen_threadgate',
        account: BOB,
      }),
    ).toBe(state)
  })

  /*
   * The drafts list is the current account's, which keeps lists it does not
   * own, as it may when posting as itself.
   */
  it('are kept in a restored draft', () => {
    const state = composerReducer(createState(), {
      type: 'restore_from_draft',
      draftId: 'draft',
      draftAccountDid: BOB,
      posts: createState().thread.posts,
      threadgateAllow: [
        {$type: 'app.bsky.feed.threadgate#listRule', list: ALICE_LIST},
        {$type: 'app.bsky.feed.threadgate#listRule', list: BOB_LIST},
      ],
      postgateEmbeddingRules: [],
      loadedMedia: new Map(),
      originalLocalRefs: new Set(),
    })

    expect(state.thread.threadgate).toEqual([
      {type: 'list', list: ALICE_LIST},
      {type: 'list', list: BOB_LIST},
    ])
  })
})

describe('mark_saved', () => {
  const image = (id: string, localRefPath?: string) =>
    ({
      alt: '',
      source: {id, path: `/cache/${id}.jpg`, width: 1, height: 1, mime: ''},
      localRefPath,
    }) as ComposerImage

  function loadedState() {
    const state = createState()
    return {
      ...state,
      draftId: 'loaded',
      draftAccountDid: ALICE,
      isDirty: true,
      originalLocalRefs: new Set(['image:old-a', 'image:old-b']),
      thread: {
        ...state.thread,
        posts: [
          {
            ...state.thread.posts[0],
            embed: {
              ...state.thread.posts[0].embed,
              media: {
                type: 'images' as const,
                images: [image('a', 'image:old-a'), image('c')],
              },
            },
          },
        ],
      },
    }
  }

  function localRefPaths(state: ComposerState) {
    const media = state.thread.posts[0].embed.media
    return media?.type === 'images' && media.images.map(i => i.localRefPath)
  }

  it('keeps editing the loaded draft’s media when the draft stays put', () => {
    const state = loadedState()
    const nextState = composerReducer(state, {
      type: 'mark_saved',
      draftId: 'loaded',
      draftAccountDid: ALICE,
      localRefs: new Set(['image:old-a', 'image:c']),
    })

    expect(nextState.draftId).toBe('loaded')
    expect(nextState.draftAccountDid).toBe(ALICE)
    expect(nextState.isDirty).toBe(false)
    expect(nextState.originalLocalRefs).toEqual(
      new Set(['image:old-a', 'image:c']),
    )
    expect(nextState.thread).toBe(state.thread)
  })

  it('edits a moved draft’s own copies of the media from then on', () => {
    const nextState = composerReducer(loadedState(), {
      type: 'mark_saved',
      draftId: 'moved',
      draftAccountDid: BOB,
      localRefs: new Set(['image:new-a', 'image:new-c']),
      moved: {
        imageLocalRefPaths: new Map([
          ['a', 'image:new-a'],
          ['c', 'image:new-c'],
        ]),
        copiedPaths: new Map(),
        loadedMedia: new Map(),
      },
    })

    expect(nextState.draftId).toBe('moved')
    expect(nextState.draftAccountDid).toBe(BOB)
    expect(nextState.isDirty).toBe(false)
    expect(nextState.originalLocalRefs).toEqual(
      new Set(['image:new-a', 'image:new-c']),
    )
    expect(localRefPaths(nextState)).toEqual(['image:new-a', 'image:new-c'])
  })

  /*
   * On native a loaded draft's media are read from the draft's own files,
   * which are deleted once the draft moves away.
   */
  it('reads media loaded from the moved draft from their copies', () => {
    const state = loadedState()
    const draftFile = '/drafts/image%3Aold-a'
    const loaded = {
      ...state,
      loadedMediaMap: new Map([['image:old-a', draftFile]]),
      thread: {
        ...state.thread,
        posts: [
          {
            ...state.thread.posts[0],
            embed: {
              ...state.thread.posts[0].embed,
              media: {
                type: 'images' as const,
                images: [
                  {
                    ...image('a', 'image:old-a'),
                    source: {...image('a').source, path: draftFile},
                    transformed: {
                      path: '/cache/a-cropped.jpg',
                      width: 2,
                      height: 3,
                      mime: 'image/jpeg',
                    },
                  },
                  image('c'),
                ],
              },
            },
          },
        ],
      },
    }
    const nextState = composerReducer(loaded, {
      type: 'mark_saved',
      draftId: 'moved',
      draftAccountDid: BOB,
      localRefs: new Set(['image:new-a', 'image:new-c']),
      moved: {
        imageLocalRefPaths: new Map([
          ['a', 'image:new-a'],
          ['c', 'image:new-c'],
        ]),
        copiedPaths: new Map([
          ['/cache/a-cropped.jpg', '/drafts/image%3Anew-a'],
          ['/cache/c.jpg', '/drafts/image%3Anew-c'],
        ]),
        loadedMedia: new Map([
          ['image:new-a', '/drafts/image%3Anew-a'],
          ['image:new-c', '/drafts/image%3Anew-c'],
        ]),
      },
    })

    const media = nextState.thread.posts[0].embed.media
    expect(media?.type === 'images' && media.images).toEqual([
      {
        alt: '',
        localRefPath: 'image:new-a',
        source: {
          id: 'a',
          path: '/drafts/image%3Anew-a',
          width: 2,
          height: 3,
          mime: 'image/jpeg',
        },
      },
      // Not read from the moved draft's files, so left as it is.
      {...image('c'), localRefPath: 'image:new-c'},
    ])
    expect(nextState.loadedMediaMap).toEqual(
      new Map([
        ['image:new-a', '/drafts/image%3Anew-a'],
        ['image:new-c', '/drafts/image%3Anew-c'],
      ]),
    )
  })

  it('reads a video loaded from the moved draft from its copy', () => {
    const state = createState()
    const draftFile = '/drafts/video%3Aold'
    const video = {
      status: 'done',
      asset: {uri: draftFile},
      video: {uri: draftFile, mimeType: 'video/mp4', size: 1},
    } as unknown as VideoState
    const loaded = {
      ...state,
      loadedMediaMap: new Map([['video:video/mp4:old.mp4', draftFile]]),
      thread: {
        ...state.thread,
        posts: [
          {
            ...state.thread.posts[0],
            embed: {
              ...state.thread.posts[0].embed,
              media: {type: 'video' as const, video},
            },
          },
        ],
      },
    }
    const nextState = composerReducer(loaded, {
      type: 'mark_saved',
      draftId: 'moved',
      draftAccountDid: BOB,
      localRefs: new Set(['video:video/mp4:new.mp4']),
      moved: {
        imageLocalRefPaths: new Map(),
        copiedPaths: new Map([[draftFile, '/drafts/video%3Anew']]),
        loadedMedia: new Map([
          ['video:video/mp4:new.mp4', '/drafts/video%3Anew'],
        ]),
      },
    })

    const media = nextState.thread.posts[0].embed.media
    expect(media?.type === 'video' && media.video).toMatchObject({
      asset: {uri: '/drafts/video%3Anew'},
      video: {uri: '/drafts/video%3Anew'},
    })
  })
})
