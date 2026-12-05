import {createPostgateRecord} from '#/state/queries/postgate/util'
import {threadgateRecordToAllowUISetting} from '#/state/queries/threadgate'
import {type app} from '#/lexicons'
import {composerReducer, createComposerState} from './composer'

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

  it('start as a placeholder while the defaults load', () => {
    expect(createState().interactionSettingsOrigin).toEqual({
      threadgate: {type: 'placeholder'},
      postgate: {type: 'placeholder'},
    })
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
