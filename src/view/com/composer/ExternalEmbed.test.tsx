import {type ModerationOpts, type ModerationUI} from '@bsky/sdk/moderation'
import {render, screen} from '@testing-library/react-native'

import {type ResolvedLink} from '#/lib/api/resolve'
import {type app} from '#/lexicons'
import {ExternalEmbedLink} from './ExternalEmbed'

let mockData: ResolvedLink | undefined
let mockAtProvider = false
let mockAtmosphereEnabled = false
const mockAtmosphereEmbed = jest.fn((_props: Record<string, unknown>) => null)
let mockOpts: ModerationOpts | undefined
let mockOverride:
  {status: 'loading'} | {status: 'ready'; value: ModerationOpts} | undefined

jest.mock('#/state/queries/resolve-link', () => ({
  useResolveLinkQuery: () => ({data: mockData, error: undefined}),
  useResolveGifQuery: () => ({}),
}))
jest.mock('#/analytics', () => ({
  useAnalytics: () => ({
    features: {
      PostAtmosphereEmbedEnable: 'post_atmosphere_embed:enable',
      enabled: () => mockAtmosphereEnabled,
    },
  }),
}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () =>
    mockOverride
      ? mockOverride.status === 'ready'
        ? mockOverride.value
        : undefined
      : mockOpts,
  useModerationOptsOverride: () => mockOverride,
  useIsModerationOptsSettled: () =>
    mockOverride ? mockOverride.status !== 'loading' : !!mockOpts,
}))
// Only the gate's placeholder is rendered here.
jest.mock('#/components/Admonition', () => ({}))
jest.mock('#/components/Button', () => ({}))
jest.mock('#/alf', () => ({
  atoms: {},
  useTheme: () => ({atoms: {}, palette: {}}),
}))
jest.mock('#/components/moderation/ContentHider', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    ContentHider: (props: object) =>
      createElement(View, {...props, testID: 'contentHider'}),
    InertContentProvider: ({children}: {children: React.ReactNode}) => children,
  }
})
jest.mock('#/components/Post/Embed/AtCard', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {AtCard: () => createElement(View, {testID: 'atCard'})}
})
jest.mock('#/components/Post/Embed/AtCard/providers', () => ({
  getAtCardProvider: () => (mockAtProvider ? {} : undefined),
}))
jest.mock('#/components/Post/Embed/StandardSiteEmbed', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    StandardSiteEmbed: () => createElement(View, {testID: 'standardSiteEmbed'}),
  }
})
// Unrelated preview kinds and composer chrome aren't exercised here.
jest.mock('#/lib/strings/errors', () => ({}))
jest.mock('#/view/com/composer/ExternalEmbedRemoveBtn', () => ({
  ExternalEmbedRemoveBtn: () => null,
}))
jest.mock('#/components/Loader', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {Loader: () => createElement(View, {testID: 'loader'})}
})
jest.mock('#/components/Post/Embed/AtmosphereEmbed', () => ({
  AtmosphereEmbed: (props: Record<string, unknown>) =>
    mockAtmosphereEmbed(props),
  getAtmosphereEmbedContent: () => ({type: 'article', view: {}}),
}))
jest.mock('#/components/Post/Embed/ExternalEmbed', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {ExternalEmbed: () => createElement(View, {testID: 'externalEmbed'})}
})
jest.mock('#/components/Post/Embed/FeedEmbed', () => ({}))
jest.mock('#/components/Post/Embed/JoinRequestEmbed', () => ({}))
jest.mock('#/components/Post/Embed/ListEmbed', () => ({}))
jest.mock('#/components/StarterPack/StarterPackCard', () => ({}))
jest.mock('#/components/Typography', () => ({}))

const ACCOUNT_DID = 'did:web:viewer.test'
const uri = 'https://owner.test/article'
const ref = {
  uri: 'at://did:web:owner.test/site.standard.document/1',
  cid: 'bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
} as const
const label = {
  src: 'did:web:owner.test',
  uri: ref.uri,
  val: 'porn',
  cts: '2026-12-03T12:00:00Z',
} as const
const opts: ModerationOpts = {
  userDid: 'did:web:viewer.test',
  prefs: {
    adultContentEnabled: true,
    labels: {porn: 'warn'},
    labelers: [],
    mutedWords: [],
    hiddenPosts: [],
  },
}

function resolved(
  external: Partial<app.bsky.embed.external.ViewExternal>,
): ResolvedLink {
  return {
    type: 'external',
    uri,
    title: 'Title',
    description: 'Description',
    thumb: undefined,
    view: {
      $type: 'app.bsky.embed.external#view',
      external: {uri, title: 'Title', description: 'Description', ...external},
    },
  }
}

/**
 * The element types of the ancestors of `node` that keep presses, or screen
 * readers, from reaching it.
 */
function reachBlockers(node: ReturnType<typeof screen.getByTestId>) {
  const blockers: unknown[] = []
  for (let parent = node.parent; parent; parent = parent.parent) {
    const style = [parent.props?.style].flat(Infinity) as (
      {pointerEvents?: string} | undefined
    )[]
    if (
      parent.props?.pointerEvents === 'none' ||
      style.some(s => s?.pointerEvents === 'none') ||
      parent.props?.importantForAccessibility === 'no-hide-descendants'
    ) {
      blockers.push(parent.type)
    }
  }
  return blockers
}

beforeEach(() => {
  mockData = undefined
  mockAtProvider = false
  mockAtmosphereEnabled = false
  mockAtmosphereEmbed.mockClear()
  mockOpts = opts
  mockOverride = undefined
})

it.each([
  {atProvider: false, testID: 'standardSiteEmbed'},
  {atProvider: true, testID: 'atCard'},
])(
  'hides a labeled $testID preview the way the feed does',
  ({atProvider, testID}) => {
    mockAtProvider = atProvider
    mockData = resolved({associatedRefs: [ref], labels: [label]})
    render(
      <ExternalEmbedLink
        accountDid={ACCOUNT_DID}
        uri={uri}
        hasQuote={false}
        onRemove={() => {}}
      />,
    )

    const hider = screen.getByTestId('contentHider')
    expect((hider.props.modui as ModerationUI).blur).toBe(true)
    expect(screen.getByTestId(testID)).toBeTruthy()
  },
)

it('does not hide an unlabeled card preview', () => {
  mockData = resolved({associatedRefs: [ref]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  const hider = screen.getByTestId('contentHider')
  expect((hider.props.modui as ModerationUI).blur).toBe(false)
  expect(screen.getByTestId('standardSiteEmbed')).toBeTruthy()
})

/*
 * Posting as another account, the composer's moderation settings are that
 * account's, under an override that may still be loading.
 */
it('holds a card preview back until the posting account’s settings load', () => {
  mockOverride = {status: 'loading'}
  mockData = resolved({associatedRefs: [ref], labels: [label]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  expect(screen.getByTestId('loader')).toBeTruthy()
  expect(screen.queryByTestId('standardSiteEmbed')).toBeNull()
})

it('holds a card preview back until your own settings load', () => {
  mockOpts = undefined
  mockData = resolved({associatedRefs: [ref], labels: [label]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  expect(screen.getByTestId('loader')).toBeTruthy()
  expect(screen.queryByTestId('standardSiteEmbed')).toBeNull()
})

it('moderates a card preview with the posting account’s settings', () => {
  mockOpts = {...opts, prefs: {...opts.prefs, labels: {porn: 'ignore'}}}
  mockOverride = {status: 'ready', value: opts}
  mockData = resolved({associatedRefs: [ref], labels: [label]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  const hider = screen.getByTestId('contentHider')
  expect((hider.props.modui as ModerationUI).blur).toBe(true)
})

it('keeps a hidden card preview’s controls pressable', () => {
  mockData = resolved({associatedRefs: [ref], labels: [label]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  const hider = screen.getByTestId('contentHider')
  expect((hider.props.modui as ModerationUI).blur).toBe(true)
  expect(reachBlockers(hider)).toEqual([])
})

it('keeps a plain link preview out of reach', () => {
  mockData = resolved({})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  const preview = screen.getByTestId('externalEmbed', {
    includeHiddenElements: true,
  })
  const outOfReach = (prop: string, value: unknown) => {
    for (let parent = preview.parent; parent; parent = parent.parent) {
      const style = [parent.props?.style].flat(Infinity) as (
        Record<string, unknown> | undefined
      )[]
      if (
        parent.props?.[prop] === value ||
        style.some(s => s?.[prop] === value)
      ) {
        return true
      }
    }
    return false
  }
  expect(outOfReach('pointerEvents', 'none')).toBe(true)
  expect(outOfReach('accessibilityElementsHidden', true)).toBe(true)
  expect(outOfReach('importantForAccessibility', 'no-hide-descendants')).toBe(
    true,
  )
})

it('moderates an Atmosphere preview with the card’s own labels, as the feed does', () => {
  mockAtmosphereEnabled = true
  mockData = resolved({labels: [label]})
  render(
    <ExternalEmbedLink
      accountDid={ACCOUNT_DID}
      uri={uri}
      hasQuote={false}
      onRemove={() => {}}
    />,
  )

  expect(mockAtmosphereEmbed).toHaveBeenCalled()
  const {external} = mockAtmosphereEmbed.mock.calls.at(-1)![0] as {
    external: app.bsky.embed.external.ViewExternal
  }
  expect(external.labels).toEqual([label])
})
