import {View} from 'react-native'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, screen} from '@testing-library/react-native'

import * as FeedCard from '#/components/FeedCard'
import * as ListCard from '#/components/ListCard'
import {AtCard} from '#/components/Post/Embed/AtCard'
import {type app} from '#/lexicons'
import {ViewerAccountProvider} from './ViewerAccount'

/*
 * The composer shows link and quote previews read as the account posting,
 * which need not be the current one. Shared cards below a
 * `ViewerAccountProvider` naming another account must not write that view
 * into the current account's caches, and must read anything else as it.
 */

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const AUTHOR = 'did:plc:author'

jest.mock('#/state/session', () => ({
  useSession: () => ({
    hasSession: true,
    currentAccount: {did: 'did:plc:alice'},
  }),
}))

/*
 * What these write is the current account's cache; stubbed so this suite
 * does not load the query modules.
 */
const mockPrecacheFeed = jest.fn()
const mockPrecacheList = jest.fn()
jest.mock('#/state/queries/feed', () => ({
  precacheFeedFromGeneratorView: (...args: unknown[]) =>
    mockPrecacheFeed(...args),
  precacheList: (...args: unknown[]) => mockPrecacheList(...args),
}))

const mockProfileQuery = jest.fn()
jest.mock('#/state/queries/profile', () => ({
  useProfileQuery: (args: unknown) => mockProfileQuery(args),
}))
jest.mock('#/state/queries/preferences', () => ({
  usePreferencesQuery: () => ({data: undefined}),
  useAddSavedFeedsMutation: () => ({isPending: false}),
  useRemoveFeedMutation: () => ({isPending: false}),
}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () => undefined,
}))
jest.mock('#/features/liveEvents/context', () => ({
  useActiveLiveEventFeedUris: () => new Set(),
}))
jest.mock('#/logger', () => ({logger: {error: () => {}}}))
jest.mock('#/lib/haptics', () => ({useHaptics: () => ({})}))
jest.mock('#/lib/sharing', () => ({shareUrl: () => {}}))
jest.mock('#/alf', () => {
  const styles = new Proxy({}, {get: () => ({})})
  return {
    atoms: styles,
    useTheme: () => ({atoms: styles, palette: styles}),
    useBreakpoints: () => ({gtPhone: true}),
    select: () => undefined,
    web: () => undefined,
    native: () => undefined,
    platform: () => undefined,
  }
})
jest.mock('#/components/Link', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Link: ({children}: {children: React.ReactNode}) =>
      createElement(View, null, children),
  }
})
jest.mock('#/components/Button', () => {
  const {Text, View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Button: ({children}: {children: React.ReactNode}) =>
      createElement(View, null, children),
    ButtonIcon: () => null,
    ButtonText: Text,
  }
})
jest.mock('#/components/Prompt', () => ({
  usePromptControl: () => ({}),
  Basic: () => null,
}))
jest.mock('#/components/Toast', () => ({show: () => {}}))
jest.mock('#/components/Loader', () => ({Loader: () => null}))
jest.mock('#/components/RichText', () => ({RichText: () => null}))
jest.mock('#/components/Divider', () => ({Divider: () => null}))
const mockHiderOuter = jest.fn()
jest.mock('#/components/moderation/Hider', () => ({
  Outer: (props: object) => {
    mockHiderOuter(props)
    return null
  },
}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/view/com/util/UserAvatar', () => ({UserAvatar: () => null}))

const feedView = {
  $type: 'app.bsky.feed.defs#generatorView',
  uri: `at://${AUTHOR}/app.bsky.feed.generator/feed`,
  cid: 'bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a',
  did: 'did:web:feed.example',
  creator: {did: AUTHOR, handle: 'author.test'},
  displayName: 'Feed',
  likeCount: 1,
  viewer: {like: `at://${BOB}/app.bsky.feed.like/like`},
  indexedAt: '2026-01-01T00:00:00.000Z',
} as app.bsky.feed.defs.GeneratorView

const listView = {
  $type: 'app.bsky.graph.defs#listView',
  uri: `at://${AUTHOR}/app.bsky.graph.list/list`,
  cid: 'bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a',
  name: 'List',
  purpose: 'app.bsky.graph.defs#curatelist',
  creator: {did: AUTHOR, handle: 'author.test'},
  viewer: {muted: true},
  indexedAt: '2026-01-01T00:00:00.000Z',
} as app.bsky.graph.defs.ListView

function setup(element: React.ReactElement, viewer?: `did:plc:${string}`) {
  i18n.loadAndActivate({locale: 'en', messages: {}})
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider i18n={i18n}>
        {viewer ? (
          <ViewerAccountProvider accountDid={viewer} handle="viewer.test">
            {element}
          </ViewerAccountProvider>
        ) : (
          element
        )}
      </I18nProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockPrecacheFeed.mockReset()
  mockPrecacheList.mockReset()
  mockHiderOuter.mockReset()
  mockProfileQuery.mockReset().mockReturnValue({data: undefined})
})

describe('FeedCard.Link', () => {
  it('precaches the current account’s view', () => {
    setup(
      <FeedCard.Link view={feedView}>
        <View />
      </FeedCard.Link>,
    )
    expect(mockPrecacheFeed).toHaveBeenCalledWith(expect.anything(), feedView)
  })

  it('precaches a view set to be the current account’s', () => {
    setup(
      <FeedCard.Link view={feedView}>
        <View />
      </FeedCard.Link>,
      ALICE,
    )
    expect(mockPrecacheFeed).toHaveBeenCalledWith(expect.anything(), feedView)
  })

  it('writes nothing read as another account', () => {
    setup(
      <FeedCard.Link view={feedView}>
        <View />
      </FeedCard.Link>,
      BOB,
    )
    expect(mockPrecacheFeed).not.toHaveBeenCalled()
  })
})

describe('ListCard.Link', () => {
  it('precaches the current account’s view', () => {
    setup(
      <ListCard.Link view={listView}>
        <View />
      </ListCard.Link>,
    )
    expect(mockPrecacheList).toHaveBeenCalledWith(expect.anything(), listView)
  })

  it('writes nothing read as another account', () => {
    setup(
      <ListCard.Link view={listView}>
        <View />
      </ListCard.Link>,
      BOB,
    )
    expect(mockPrecacheList).not.toHaveBeenCalled()
  })
})

describe('ListCard.TitleAndByline', () => {
  const bobsList = {
    did: BOB,
    handle: 'bob.test',
  } as app.bsky.actor.defs.ProfileViewBasic
  const alicesList = {
    did: ALICE,
    handle: 'alice.test',
  } as app.bsky.actor.defs.ProfileViewBasic

  it('lets the current account reveal its own hidden list', () => {
    setup(<ListCard.TitleAndByline title="List" creator={alicesList} />)
    expect(mockHiderOuter).toHaveBeenCalledWith(
      expect.objectContaining({allowOverride: true}),
    )
  })

  it('treats the list as its own for the account it is shown to', () => {
    setup(<ListCard.TitleAndByline title="List" creator={bobsList} />, BOB)
    expect(mockHiderOuter).toHaveBeenCalledWith(
      expect.objectContaining({
        allowOverride: true,
        isContentVisibleInitialState: true,
      }),
    )
  })

  it('does not treat the current account’s list as the other’s', () => {
    setup(<ListCard.TitleAndByline title="List" creator={alicesList} />, BOB)
    expect(mockHiderOuter).toHaveBeenCalledWith(
      expect.objectContaining({allowOverride: false}),
    )
  })
})

describe('FeedCard.SaveButton', () => {
  it('saves to the current account’s feeds from its own view', () => {
    setup(<FeedCard.SaveButton view={feedView} />)
    expect(screen.getByText('Pin feed')).toBeTruthy()
  })

  it('is hidden for another account’s view', () => {
    setup(<FeedCard.SaveButton view={feedView} />, BOB)
    expect(screen.queryByText('Pin feed')).toBeNull()
  })
})

describe('AtCard', () => {
  const view = {
    uri: 'https://attie.ai/site/example',
    title: 'Site',
    description: '',
  } as app.bsky.embed.external.ViewExternal

  it('reads the author as the account it is shown to', () => {
    setup(<AtCard view={view} authorDid={AUTHOR} />, BOB)
    expect(mockProfileQuery).toHaveBeenCalledWith({
      did: AUTHOR,
      accountDid: BOB,
    })
    expect(mockProfileQuery).not.toHaveBeenCalledWith(
      expect.objectContaining({did: AUTHOR, accountDid: undefined}),
    )
  })
})
