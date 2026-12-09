import {type AtUriString} from '@atproto/syntax'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {act, renderHook} from '@testing-library/react-native'

import {
  toSubscribableView,
  useAtmosphereLike,
} from '#/components/atmosphere/Likes/useAtmosphereLike'
import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import {type app, site} from '#/lexicons'

const mockCreate = jest.fn()
const mockTap = jest.fn()
const mockLogAction = jest.fn()
const mockWelcome = jest.fn()

jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: 'did:plc:viewer'}}),
  usePdsClient: () => ({create: mockCreate, delete: jest.fn()}),
  useRequireAuth: () => (fn: () => Promise<void>) => fn(),
}))
jest.mock('#/lib/haptics', () => ({useHaptics: () => ({tap: mockTap})}))
jest.mock('#/screens/Atmosphere/feedback', () => ({
  useAtmosphereFeedback: () => undefined,
}))
jest.mock('#/screens/Atmosphere/metrics/context', () => ({
  useLogContentAction: () => mockLogAction,
}))
jest.mock(
  '#/components/atmosphere/Dialogs/AtmosphereFirstActionWelcomeDialog',
  () => ({
    useAtmosphereFirstActionWelcome: () => ({onCreate: mockWelcome}),
  }),
)
jest.mock('#/components/Toast', () => ({show: () => {}}))
jest.mock('#/logger', () => ({logger: {error: () => {}}}))

i18n.loadAndActivate({locale: 'en', messages: {}})
beforeEach(() => jest.clearAllMocks())
const noWelcome = {subject: undefined}
const wrapper = ({children}: {children: React.ReactNode}) => (
  <I18nProvider i18n={i18n}>{children}</I18nProvider>
)

const document: AtUriString = 'at://did:plc:author/site.standard.document/abc'
const view = (likeCount: number) => ({
  likeCount,
  viewer: {},
  associatedRefs: [{uri: document, cid: 'cid'}],
})

/**
 * The same article from two queries can carry different counts. Liking it
 * from one card must show as liked, with its own count plus one, on the other
 * instead of letting a second tap create a duplicate record.
 */
test('shares an optimistic like across views with different counts', async () => {
  mockCreate.mockResolvedValue({uri: 'at://did:plc:viewer/recommend/1'})
  const a = renderHook(
    () => useAtmosphereLike(view(5), 'recommend', 'card', noWelcome),
    {
      wrapper,
    },
  )
  const b = renderHook(
    () => useAtmosphereLike(view(9), 'recommend', 'card', noWelcome),
    {
      wrapper,
    },
  )

  await act(() => {
    a.result.current.toggle()
    return Promise.resolve()
  })

  expect(a.result.current).toMatchObject({isLiked: true, likeCount: 6})
  expect(b.result.current).toMatchObject({isLiked: true, likeCount: 10})
})

/**
 * Publication views from some endpoints leave out `viewer` when the appview
 * couldn't look up the viewer's subscription. Subscribing then could create
 * a duplicate record, so it waits for a known (if empty) `viewer`.
 */
test('subscribes only when the viewer’s subscription is known', async () => {
  mockCreate.mockResolvedValue({uri: 'at://did:plc:viewer/subscription/1'})
  const publication = {
    uri: 'https://example.com',
    title: 'Field Notes',
    description: '',
    subscriptionCount: 3,
    associatedRefs: [
      {uri: 'at://did:plc:author/site.standard.publication/abc', cid: 'cid'},
    ],
  } satisfies app.bsky.embed.external.ViewArticlePublication
  const unknown = renderHook(
    () =>
      useAtmosphereLike(
        toSubscribableView(publication),
        'subscribe',
        'card',
        noWelcome,
      ),
    {wrapper},
  )
  expect(unknown.result.current.canLike).toBe(false)

  const known = renderHook(
    () =>
      useAtmosphereLike(
        toSubscribableView({...publication, viewer: {}}),
        'subscribe',
        'card',
        noWelcome,
      ),
    {wrapper},
  )
  expect(known.result.current.canLike).toBe(true)

  await act(() => {
    known.result.current.toggle()
    return Promise.resolve()
  })

  expect(mockCreate).toHaveBeenCalledWith(
    site.standard.graph.subscription,
    expect.objectContaining({publication: publication.associatedRefs[0].uri}),
    {repo: 'did:plc:viewer'},
  )
  expect(known.result.current).toMatchObject({isLiked: true, likeCount: 4})
})

/**
 * Without a subject there's nothing to write, and without `viewer` liking
 * could create a duplicate. Pressing then must do nothing at all, not just
 * skip the write.
 */
const unliked = {
  likeCount: 2,
  associatedRefs: [
    {uri: 'at://did:plc:author/site.standard.document/unliked', cid: 'cid'},
    {uri: 'at://did:plc:author/social.grain.gallery/unliked', cid: 'cid'},
  ],
} satisfies Parameters<typeof useAtmosphereLike>[0]
const noSubject = {...unliked, viewer: {}, associatedRefs: []}
test.each([
  ['recommend', 'no viewer', unliked],
  ['recommend', 'no subject', noSubject],
  ['favorite', 'no viewer', unliked],
  ['favorite', 'no subject', noSubject],
] as const)('%s with %s is a no-op', async (kind, _case, likeView) => {
  const {result} = renderHook(
    () =>
      useAtmosphereLike(likeView, kind, 'card', {
        subject: {kind, view: {} as never},
      }),
    {wrapper},
  )
  expect(result.current.canLike).toBe(false)

  await act(() => {
    result.current.toggle()
    return Promise.resolve()
  })

  expect(mockCreate).not.toHaveBeenCalled()
  expect(mockTap).not.toHaveBeenCalled()
  expect(mockLogAction).not.toHaveBeenCalled()
  expect(mockWelcome).not.toHaveBeenCalled()
  expect(result.current).toMatchObject({isLiked: false, likeCount: 2})
})

/**
 * Shown as another account, such as a link preview in the composer posting as
 * it, a card is that account's view: the current account's optimistic likes
 * do not apply to it, and it cannot be liked from, since likes are written as
 * the current account.
 */
test('keeps another account’s view apart from the current account’s likes', async () => {
  mockCreate.mockResolvedValue({uri: 'at://did:plc:viewer/recommend/2'})
  const otherDocument: AtUriString =
    'at://did:plc:author/site.standard.document/other'
  const otherView = {
    likeCount: 5,
    viewer: {},
    associatedRefs: [{uri: otherDocument, cid: 'cid'}],
  }
  const mine = renderHook(
    () => useAtmosphereLike(otherView, 'recommend', 'card', noWelcome),
    {wrapper},
  )
  const theirs = renderHook(
    () => useAtmosphereLike(otherView, 'recommend', 'card', noWelcome),
    {
      wrapper: ({children}: {children: React.ReactNode}) => (
        <I18nProvider i18n={i18n}>
          <ViewerAccountProvider accountDid="did:plc:other" handle="other.test">
            {children}
          </ViewerAccountProvider>
        </I18nProvider>
      ),
    },
  )
  expect(theirs.result.current.canLike).toBe(false)

  await act(() => {
    mine.result.current.toggle()
    return Promise.resolve()
  })
  expect(mine.result.current).toMatchObject({isLiked: true, likeCount: 6})
  expect(theirs.result.current).toMatchObject({isLiked: false, likeCount: 5})

  mockCreate.mockClear()
  await act(() => {
    theirs.result.current.toggle()
    return Promise.resolve()
  })
  expect(mockCreate).not.toHaveBeenCalled()
})
