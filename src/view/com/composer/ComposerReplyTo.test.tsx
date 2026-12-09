import {type $Typed} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {
  moderatePost,
  type ModerationOpts,
  type ModerationUI,
} from '@bsky/sdk/moderation'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {fireEvent, render, screen, within} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {type ComposerOptsPostRef} from '#/state/shell/composer'
import {type app} from '#/lexicons'
import {ComposerReplyTo} from './ComposerReplyTo'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString
const AUTHOR = 'did:plc:author' as DidString

let mockOverride: ModerationOptsLoadable | undefined
let mockOpts: ModerationOpts | undefined
let mockPostQuery: {
  isSuccess: boolean
  isError: boolean
  isFetching: boolean
  data?: app.bsky.feed.defs.PostView
  error?: Error
  refetch: jest.Mock
}
const mockUsePostQuery = jest.fn(
  (_uri: string, _options: unknown) => mockPostQuery,
)
const mockAvatar = jest.fn(
  (_props: {moderation?: ModerationUI; disableHoverCard?: boolean}) => null,
)
const mockQuoteEmbed = jest.fn(
  (_props: {embed: {type: string; view: app.bsky.embed.record.ViewRecord}}) =>
    null,
)

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () => mockOpts,
  useModerationOptsOverride: () => mockOverride,
}))
jest.mock('#/state/queries/post', () => {
  class PostNotFoundError extends Error {}
  return {
    PostNotFoundError,
    usePostQuery: (uri: string, options: unknown) =>
      mockUsePostQuery(uri, options),
  }
})
jest.mock('#/view/com/util/UserAvatar', () => ({
  PreviewableUserAvatar: (props: {moderation?: ModerationUI}) =>
    mockAvatar(props),
}))
jest.mock('#/components/LiveRegion', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    LiveRegion: (props: {children?: React.ReactNode}) =>
      createElement(View, {testID: 'liveRegion'}, props.children),
  }
})
jest.mock('#/components/moderation/ModerationOptsGate', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement, Fragment} =
    jest.requireActual<typeof import('react')>('react')
  return {
    // Only rendered here once the override is ready.
    ModerationOptsGate: (props: {children: React.ReactNode}) =>
      createElement(Fragment, null, props.children),
    ModerationPlaceholder: () =>
      createElement(View, {testID: 'moderationPlaceholder'}),
  }
})
jest.mock('#/components/Admonition', () => {
  const {Pressable, Text, View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  const pass = (props: object) => createElement(View, props)
  return {
    Admonition: (props: object) => createElement(Text, props),
    Outer: pass,
    Row: pass,
    Content: pass,
    Text: (props: object) => createElement(Text, props),
    Icon: () => null,
    Button: (props: object) => createElement(Pressable, props),
  }
})
jest.mock('#/components/Button', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {ButtonText: Text}
})
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/components/Post/Embed', () => ({
  QuoteEmbed: (props: {
    embed: {type: string; view: app.bsky.embed.record.ViewRecord}
  }) => mockQuoteEmbed(props),
}))
jest.mock('#/components/ProfileBadges', () => ({ProfileBadges: () => null}))
jest.mock('expo-image', () => ({Image: () => null}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({
    atoms: new Proxy({}, {get: () => ({})}),
    palette: {},
  }),
  utils: {alpha: () => ''},
  web: () => undefined,
}))

const author = {
  did: AUTHOR,
  handle: 'author.test',
  // A self-applied adult label, which blurs the avatar unless shown.
  labels: [
    {
      src: AUTHOR,
      uri: `at://${AUTHOR}/app.bsky.actor.profile/self`,
      val: 'porn',
      cts: '2026-01-01T00:00:00.000Z',
    },
  ],
} as app.bsky.actor.defs.ProfileViewBasic

const post = {
  $type: 'app.bsky.feed.defs#postView',
  uri: `at://${AUTHOR}/app.bsky.feed.post/1`,
  cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
  author,
  record: {
    $type: 'app.bsky.feed.post',
    text: 'hello',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  indexedAt: '2026-01-01T00:00:00.000Z',
} as app.bsky.feed.defs.PostView

function optsFor(
  did: DidString,
  adultContentEnabled: boolean,
  mutedWords: ModerationOpts['prefs']['mutedWords'] = [],
): ModerationOpts {
  return {
    userDid: did,
    prefs: {
      adultContentEnabled,
      labels: {porn: 'ignore'},
      labelers: [],
      mutedWords,
      hiddenPosts: [],
    },
  }
}

const QUOTED = 'did:plc:quoted' as DidString
const quotedUri = `at://${QUOTED}/app.bsky.feed.post/q`
const quotedCid = 'bafyreiaquotedquotedquotedquotedquotedquotedquotedquoted'

/** The quoted post as the current account sees it: a readable record. */
const quoteAsAlice = {
  $type: 'app.bsky.embed.record#view',
  record: {
    $type: 'app.bsky.embed.record#viewRecord',
    uri: quotedUri,
    cid: quotedCid,
    author: {did: QUOTED, handle: 'quoted.test'},
    value: {
      $type: 'app.bsky.feed.post',
      text: 'quoted',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    indexedAt: '2026-01-01T00:00:00.000Z',
  },
} as $Typed<app.bsky.embed.record.View>

const replyTo: ComposerOptsPostRef = {
  uri: post.uri,
  cid: post.cid,
  text: 'hello',
  author,
  embed: quoteAsAlice,
  // The current account has adult content enabled and shows it.
  moderation: moderatePost(post, optsFor(ALICE, true)),
}

function expand() {
  fireEvent.press(
    screen.getByLabelText(
      'Expand or collapse the full post you are replying to',
    ),
  )
}

function setup({
  override,
  postQuery = {},
}: {
  override?: ModerationOptsLoadable
  postQuery?: Partial<typeof mockPostQuery>
}) {
  mockOverride = override
  mockOpts = override?.status === 'ready' ? override.value : undefined
  mockPostQuery = {
    isSuccess: false,
    isError: false,
    isFetching: false,
    refetch: jest.fn(),
    ...postQuery,
  }
  i18n.loadAndActivate({locale: 'en', messages: {}})
  return render(
    <I18nProvider i18n={i18n}>
      <ComposerReplyTo
        replyTo={replyTo}
        accountDid={override ? BOB : ALICE}
        accountHandle={override ? 'bob.test' : 'alice.test'}
      />
    </I18nProvider>,
  )
}

function lastAvatarModeration() {
  return mockAvatar.mock.lastCall?.[0].moderation
}

beforeEach(() => jest.clearAllMocks())

describe('ComposerReplyTo', () => {
  it('uses the moderation it was opened with for the current account', () => {
    setup({override: undefined})
    expect(screen.getByText('hello')).toBeTruthy()
    expect(lastAvatarModeration()?.blur).toBe(false)
  })

  it('moderates the post as the posting account sees it', () => {
    // Bob has adult content disabled, so the label blurs the avatar.
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isSuccess: true, data: post},
    })
    expect(mockUsePostQuery).toHaveBeenCalledWith(post.uri, {
      accountDid: BOB,
    })
    expect(screen.getByText('hello')).toBeTruthy()
    expect(lastAvatarModeration()?.blur).toBe(true)
  })

  it('offers the author’s hover card only as the current account', () => {
    setup({override: undefined})
    expect(mockAvatar.mock.lastCall?.[0].disableHoverCard).toBe(false)

    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isSuccess: true, data: post},
    })
    expect(mockAvatar.mock.lastCall?.[0].disableHoverCard).toBe(true)
  })

  it('shows the text even where the posting account’s moderation would hide it', () => {
    const bobOpts = optsFor(BOB, false, [
      {value: 'hello', targets: ['content']},
    ])
    // Bob mutes a word in it, which would filter it from his feeds.
    expect(moderatePost(post, bobOpts).ui('contentList').filter).toBe(true)

    setup({
      override: {status: 'ready', value: bobOpts},
      postQuery: {isSuccess: true, data: post},
    })
    expect(screen.getByText('hello')).toBeTruthy()
  })

  it('holds the post back while it loads as the posting account', () => {
    setup({override: {status: 'ready', value: optsFor(BOB, false)}})
    expect(screen.getByTestId('moderationPlaceholder')).toBeTruthy()
    expect(screen.queryByText('hello')).toBeNull()
    expect(mockAvatar).not.toHaveBeenCalled()
  })

  it('holds back a post the posting account cannot see, with no retry', () => {
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {
        isError: true,
        error: new (jest.requireMock<typeof import('#/state/queries/post')>(
          '#/state/queries/post',
        ).PostNotFoundError)(),
      },
    })
    expect(screen.queryByText('hello')).toBeNull()
    // Not a failed read: there is nothing to retry.
    expect(screen.queryByTestId('composerReplyToRetry')).toBeNull()
  })

  it('retries a post that failed to load', () => {
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isError: true, error: new Error('network')},
    })
    expect(screen.queryByText('hello')).toBeNull()
    fireEvent.press(screen.getByTestId('composerReplyToRetry'))
    expect(mockPostQuery.refetch).toHaveBeenCalledTimes(1)
  })

  it('keeps Retry, which has focus, while it retries', () => {
    const result = setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isError: true, error: new Error('network')},
    })
    fireEvent.press(screen.getByTestId('composerReplyToRetry'))
    expect(mockPostQuery.refetch).toHaveBeenCalledTimes(1)

    // Refetching a query with no data clears its error while it runs.
    mockPostQuery = {...mockPostQuery, isError: false, error: undefined}
    mockPostQuery.isFetching = true
    result.rerender(
      <I18nProvider i18n={i18n}>
        <ComposerReplyTo
          replyTo={replyTo}
          accountDid={BOB}
          accountHandle="bob.test"
        />
      </I18nProvider>,
    )
    fireEvent.press(screen.getByTestId('composerReplyToRetry'))
    // Already retrying.
    expect(mockPostQuery.refetch).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('moderationPlaceholder')).toBeNull()
  })

  it('announces only a notice, not the post once it loads', () => {
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isSuccess: true, data: post},
    })
    expect(screen.getByText('hello')).toBeTruthy()
    expect(
      within(screen.getByTestId('liveRegion')).queryByText('hello'),
    ).toBeNull()

    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {isError: true, error: new Error('network')},
    })
    expect(
      within(screen.getByTestId('liveRegion')).getByTestId(
        'composerReplyToRetry',
      ),
    ).toBeTruthy()
  })

  it('shows the quoted post as the current account sees it', () => {
    setup({override: undefined})
    expand()
    expect(mockQuoteEmbed.mock.lastCall?.[0].embed.view).toBe(
      quoteAsAlice.record,
    )
  })

  it('shows the post as the posting account sees it', () => {
    const labeledQuote = {
      ...quoteAsAlice.record,
      labels: [
        {
          src: 'did:plc:labeler',
          uri: quotedUri,
          val: 'rude',
          cts: '2026-01-01T00:00:00.000Z',
        },
      ],
    } as $Typed<app.bsky.embed.record.ViewRecord>
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {
        isSuccess: true,
        data: {
          ...post,
          author: {...author, displayName: 'Author as Bob sees them'},
          record: {...post.record, text: 'hello as Bob sees it'},
          embed: {...quoteAsAlice, record: labeledQuote},
        },
      },
    })
    expect(screen.queryByText('hello')).toBeNull()
    expect(screen.getByText('hello as Bob sees it')).toBeTruthy()
    expect(screen.getByText('Author as Bob sees them')).toBeTruthy()
    expand()
    expect(mockQuoteEmbed.mock.lastCall?.[0].embed.view).toEqual(labeledQuote)
  })

  it('hides a quoted post the posting account sees as blocked', () => {
    setup({
      override: {status: 'ready', value: optsFor(BOB, false)},
      postQuery: {
        isSuccess: true,
        data: {
          ...post,
          embed: {
            $type: 'app.bsky.embed.record#view',
            record: {
              $type: 'app.bsky.embed.record#viewBlocked',
              uri: quotedUri,
              blocked: true,
              author: {did: QUOTED},
            },
          } as $Typed<app.bsky.embed.record.View>,
        },
      },
    })
    expand()
    expect(screen.getByText('hello')).toBeTruthy()
    expect(mockQuoteEmbed).not.toHaveBeenCalled()
  })
})
