import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, screen} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import {type app} from '#/lexicons'
import {type EmbedType} from '#/types/bsky/post'
import {ModeratedFeedEmbed} from './FeedEmbed'
import {Embed, PostDetachedEmbed, QuoteEmbed} from './index'
import {ModeratedListEmbed} from './ListEmbed'

/*
 * Under a moderation settings override, such as the composer's while posting
 * as another account, an embed gets no settings until the override is ready
 * and would show its content unmoderated. Each embed that moderates its own
 * content must hold it back until then. The gate itself is pinned by
 * ModerationOptsGate's own test; this one checks each embed goes through it.
 *
 * `ContentHider` stands in for the embed's content: everything an embed shows
 * is rendered inside it.
 */

// Full view validation needs the real CID parser, not the global mock.
jest.unmock('multiformats/cid')

let mockOverride: ModerationOptsLoadable | undefined
let mockAtmosphereEnabled = false

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () =>
    mockOverride?.status === 'ready' ? mockOverride.value : undefined,
  useModerationOptsOverride: () => mockOverride,
}))
jest.mock('#/analytics', () => ({
  useAnalytics: () => ({
    features: {
      PostAtmosphereEmbedEnable: 'post_atmosphere_embed:enable',
      enabled: (feature: string) =>
        feature === 'post_atmosphere_embed:enable' && mockAtmosphereEnabled,
    },
  }),
}))
jest.mock('#/alf', () => {
  const styles = new Proxy({}, {get: () => ({})})
  return {
    atoms: styles,
    useTheme: () => ({atoms: styles, palette: styles}),
    web: () => undefined,
    native: () => undefined,
    platform: () => undefined,
  }
})
jest.mock('#/components/moderation/ContentHider', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    ContentHider: () => createElement(View, {testID: 'contentHider'}),
  }
})
jest.mock('#/components/Admonition', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Admonition: (props: object) => createElement(Text, props),
  }
})
jest.mock('./AtCard/providers', () => ({getAtCardProvider: () => ({})}))

/*
 * Rendered only inside the stubbed `ContentHider`, if at all; stubbed so this
 * suite does not load them.
 */
jest.mock('./AtCard', () => ({AtCard: () => null}))
jest.mock('./StandardSiteEmbed', () => ({StandardSiteEmbed: () => null}))
jest.mock('./ExternalEmbed', () => ({ExternalEmbed: () => null}))
jest.mock('./ChatInviteEmbed', () => ({ChatInviteEmbed: () => null}))
jest.mock('./ImageEmbed', () => ({ImageEmbed: () => null}))
jest.mock('./VideoEmbed', () => ({VideoEmbed: () => null}))
jest.mock('./PostPlaceholder', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {PostPlaceholder: Text}
})
jest.mock('#/components/atmosphere/StandardSite/Document', () => ({
  Document: () => null,
}))
jest.mock('#/components/atmosphere/StandardSite/PublicationCard', () => ({
  PublicationCard: () => null,
}))
jest.mock('#/components/atmosphere/PhotoCard', () => ({PhotoCard: () => null}))
jest.mock('#/view/com/util/EventStopper', () => ({EventStopper: () => null}))
jest.mock('#/components/FeedCard', () => ({}))
jest.mock('#/components/ListCard', () => ({}))
jest.mock('#/components/StarterPack/StarterPackCard', () => ({
  Embed: () => null,
}))
jest.mock('#/components/SubtleHover', () => ({SubtleHover: () => null}))
jest.mock('#/components/RichText', () => ({RichText: () => null}))
jest.mock('#/components/moderation/PostAlerts', () => ({
  PostAlerts: () => null,
}))
jest.mock(
  '#/components/moderation/ReportDialog/ReportDialogMetadataContext',
  () => ({Provider: () => null}),
)
jest.mock('#/components/images/Gallery', () => ({
  GalleryBleed: ({children}: {children: React.ReactNode}) => children,
}))
jest.mock('#/components/hooks/useInteractionState', () => ({
  useInteractionState: () => ({state: false, onIn() {}, onOut() {}}),
}))
jest.mock('#/screens/PostThread/components/ThreadItemPostNumber', () => ({
  POST_NUMBER_INLINE_OFFSET: 0,
  ThreadItemPostNumber: () => null,
  useHasThreadItemPostNumber: () => false,
}))
jest.mock('#/view/com/util/Link', () => ({Link: () => null}))
jest.mock('#/view/com/util/PostMeta', () => ({PostMeta: () => null}))
jest.mock('#/lib/at-card', () => ({getEmbedCreator: () => undefined}))
jest.mock('#/lib/routes/links', () => ({makeProfileLink: () => '/'}))
jest.mock('#/state/queries/profile', () => ({
  unstableCacheProfileView: () => {},
}))
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: undefined}),
}))

const creator = {
  did: 'did:web:creator.test',
  handle: 'creator.test',
} satisfies app.bsky.actor.defs.ProfileView
const external = {
  uri: 'https://creator.test/article',
  title: 'Title',
  description: 'Description',
} satisfies app.bsky.embed.external.ViewExternal
const article = {
  $type: 'app.bsky.embed.external#viewArticle',
  uri: external.uri,
  title: 'Article',
  description: 'Description',
  likeCount: 0,
  viewer: {},
  associatedRefs: [
    {
      uri: 'at://did:web:creator.test/site.standard.document/1',
      cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    },
  ],
  associatedProfiles: [creator],
} satisfies app.bsky.embed.external.ViewArticle

const quote = {
  type: 'post',
  view: {
    $type: 'app.bsky.embed.record#viewRecord',
    uri: 'at://did:web:creator.test/app.bsky.feed.post/1',
    cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    author: creator,
    value: {
      $type: 'app.bsky.feed.post',
      text: 'Quoted',
      createdAt: '2026-12-01T00:00:00Z',
    },
    indexedAt: '2026-12-01T00:00:00Z',
  },
} as unknown as EmbedType<'post'>
const feed = {
  type: 'feed',
  view: {
    $type: 'app.bsky.feed.defs#generatorView',
    uri: 'at://did:web:creator.test/app.bsky.feed.generator/1',
    cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    did: 'did:web:feed.test',
    creator,
    displayName: 'Feed',
    indexedAt: '2026-12-01T00:00:00Z',
  },
} as unknown as EmbedType<'feed'>
const list = {
  type: 'list',
  view: {
    $type: 'app.bsky.graph.defs#listView',
    uri: 'at://did:web:creator.test/app.bsky.graph.list/1',
    cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    creator,
    name: 'List',
    purpose: 'app.bsky.graph.defs#curatelist',
    indexedAt: '2026-12-01T00:00:00Z',
  },
} as unknown as EmbedType<'list'>

const embeds: [string, boolean, () => React.ReactElement][] = [
  ['QuoteEmbed', false, () => <QuoteEmbed embed={quote} />],
  [
    'ExternalCardEmbed',
    false,
    () => (
      <Embed
        embed={{
          $type: 'app.bsky.embed.external#view',
          external,
        }}
      />
    ),
  ],
  [
    'AtmosphereEmbed',
    true,
    () => (
      <Embed
        embed={{
          $type: 'app.bsky.embed.external#view',
          external,
          data: article,
        }}
      />
    ),
  ],
  ['FeedEmbed', false, () => <ModeratedFeedEmbed embed={feed} />],
  ['ListEmbed', false, () => <ModeratedListEmbed embed={list} />],
]

i18n.loadAndActivate({locale: 'en', messages: {}})

function setup(
  override: ModerationOptsLoadable | undefined,
  atmosphereEnabled: boolean,
  element: React.ReactElement,
) {
  mockOverride = override
  mockAtmosphereEnabled = atmosphereEnabled
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider i18n={i18n}>{element}</I18nProvider>
    </QueryClientProvider>,
  )
}

describe.each(embeds)('%s', (_, atmosphereEnabled, renderEmbed) => {
  it('shows its content outside a moderation settings override', () => {
    setup(undefined, atmosphereEnabled, renderEmbed())

    expect(screen.getByTestId('contentHider')).toBeTruthy()
    expect(screen.queryByTestId('moderationOptsGateLoading')).toBeNull()
  })

  it('holds its content back while the override loads', () => {
    setup({status: 'loading'}, atmosphereEnabled, renderEmbed())

    expect(screen.queryByTestId('contentHider')).toBeNull()
    expect(screen.getByTestId('moderationOptsGateLoading')).toBeTruthy()
  })

  it('holds its content back once the override failed', () => {
    setup(
      {status: 'error', error: new Error('offline'), retry: jest.fn()},
      atmosphereEnabled,
      renderEmbed(),
    )

    expect(screen.queryByTestId('contentHider')).toBeNull()
  })
})

/*
 * Not about moderation, but this suite already loads the embeds: a detached
 * quote says who removed it as the account the embed is shown to, such as the
 * one posting in the composer.
 */
describe('PostDetachedEmbed', () => {
  const embed = {
    type: 'post_detached',
    view: {
      $type: 'app.bsky.embed.record#viewDetached',
      uri: 'at://did:plc:bob/app.bsky.feed.post/1',
      detached: true,
    },
  } satisfies EmbedType<'post_detached'>

  it('is removed by the author as the current account sees it', () => {
    setup(undefined, false, <PostDetachedEmbed embed={embed} />)
    expect(screen.getByText('Removed by author')).toBeTruthy()
  })

  it('is removed by the account it is shown to, if that removed it', () => {
    setup(
      undefined,
      false,
      <ViewerAccountProvider accountDid="did:plc:bob" handle="bob.test">
        <PostDetachedEmbed embed={embed} />
      </ViewerAccountProvider>,
    )
    expect(screen.getByText('Removed by you')).toBeTruthy()
  })
})
