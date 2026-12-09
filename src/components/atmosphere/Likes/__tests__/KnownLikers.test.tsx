import {render} from '@testing-library/react-native'

import {KnownLikers} from '#/components/atmosphere/Likes/KnownLikers'
import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import {type app} from '#/lexicons'

/*
 * Known likers are people the viewer follows, leaving out the viewer. Shown
 * as another account, such as a link preview in the composer posting as it,
 * the viewer is that account, not the current one.
 */

const mockAvatarStack = jest.fn()
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: 'did:plc:current'}}),
}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () => ({}),
}))
jest.mock('#/components/atmosphere/moderation', () => ({
  isActorHidden: () => false,
}))
jest.mock('#/components/AvatarStack', () => ({
  AvatarStack: (props: {profiles: {did: string}[]}) => {
    mockAvatarStack(props.profiles.map(profile => profile.did))
    return null
  },
}))

type Profile = app.bsky.actor.defs.ProfileViewBasic
const current: Profile = {did: 'did:plc:current', handle: 'current.test'}
const reader: Profile = {did: 'did:plc:reader', handle: 'reader.test'}
const friend: Profile = {did: 'did:plc:friend', handle: 'friend.test'}
const view = {viewer: {knownLikers: [current, reader, friend]}}

beforeEach(() => mockAvatarStack.mockReset())

it('leaves out the current account', () => {
  render(<KnownLikers view={view} />)
  expect(mockAvatarStack).toHaveBeenCalledWith([reader.did, friend.did])
})

it('leaves out the account it is shown to', () => {
  render(
    <ViewerAccountProvider accountDid="did:plc:reader" handle="reader.test">
      <KnownLikers view={view} />
    </ViewerAccountProvider>,
  )
  expect(mockAvatarStack).toHaveBeenCalledWith([current.did, friend.did])
})
