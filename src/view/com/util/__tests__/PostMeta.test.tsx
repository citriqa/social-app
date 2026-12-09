import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, screen} from '@testing-library/react-native'

import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import {type app} from '#/lexicons'
import {PostMeta} from '../PostMeta'

/*
 * Shown as another account, such as a quoted post in the composer posting as
 * it, the author is that account's view: the current account's profile
 * shadow does not apply, and hover cards, which read and act as the current
 * account, are not offered.
 */

const mockHoverCard = jest.fn()
const mockAvatar = jest.fn()
const mockUseSession = jest.fn(() => ({
  currentAccount: {did: 'did:plc:current'},
}))
jest.mock('#/state/session', () => ({
  useSession: () => mockUseSession(),
}))
jest.mock('#/state/cache/profile-shadow', () => ({
  useProfileShadow: (profile: object) => ({
    ...profile,
    displayName: 'Shadowed',
  }),
}))
jest.mock('#/state/queries/profile', () => ({
  unstableCacheProfileView: () => {},
}))
jest.mock('#/alf', () => {
  const styles = new Proxy({}, {get: () => ({})})
  return {
    atoms: styles,
    useTheme: () => ({atoms: styles, palette: styles}),
    web: () => undefined,
  }
})
jest.mock('#/components/Link', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {WebOnlyInlineLinkText: Text}
})
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/components/Post/Edited', () => ({EditedIcon: () => null}))
jest.mock('#/components/ProfileBadges', () => ({ProfileBadges: () => null}))
jest.mock('#/components/ProfileHoverCard', () => ({
  ProfileHoverCard: (props: {disable?: boolean; children: React.ReactNode}) => {
    mockHoverCard(props.disable)
    return props.children
  },
}))
jest.mock('#/features/liveNow', () => ({
  useActorStatus: () => ({isActive: false}),
}))
jest.mock('../TimeElapsed', () => ({TimeElapsed: () => null}))
jest.mock('../UserAvatar', () => ({
  PreviewableUserAvatar: (props: object) => {
    mockAvatar(props)
    return null
  },
}))

const author = {
  did: 'did:plc:author',
  handle: 'author.test',
  displayName: 'Author',
} satisfies app.bsky.actor.defs.ProfileViewBasic

i18n.loadAndActivate({locale: 'en', messages: {}})

function setup(viewer?: `did:plc:${string}`) {
  const meta = (
    <PostMeta
      author={author}
      moderation={undefined}
      showAvatar
      postHref="/post"
      postUri="at://did:plc:author/app.bsky.feed.post/1"
      timestamp="2026-01-01T00:00:00.000Z"
      linkDisabled
    />
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider i18n={i18n}>
        {viewer ? (
          <ViewerAccountProvider accountDid={viewer} handle="viewer.test">
            {meta}
          </ViewerAccountProvider>
        ) : (
          meta
        )}
      </I18nProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockHoverCard.mockReset()
  mockAvatar.mockReset()
  mockUseSession.mockClear()
})

it('does not read the session for the current account’s own view', () => {
  setup()
  // Every post shows one; reading the session would re-render each on any change.
  expect(mockUseSession).not.toHaveBeenCalled()
})

it('applies the current account’s profile shadow to its own view', () => {
  setup()
  expect(screen.getByText(/Shadowed/)).toBeTruthy()
  expect(mockHoverCard).toHaveBeenCalledWith(false)
  expect(mockAvatar).toHaveBeenCalledWith(
    expect.objectContaining({disableHoverCard: false}),
  )
})

it('shows another account’s view without it, and without hover cards', () => {
  setup('did:plc:reader')
  expect(screen.getByText(/Author/)).toBeTruthy()
  expect(screen.queryByText(/Shadowed/)).toBeNull()
  expect(mockHoverCard).toHaveBeenCalledWith(true)
  expect(mockAvatar).toHaveBeenCalledWith(
    expect.objectContaining({disableHoverCard: true}),
  )
})
