import {Text} from 'react-native'
import {type DidString} from '@atproto/syntax'
import {render, screen} from '@testing-library/react-native'

import {
  type ModerationOptsLoadable,
  useModerationOptsOverride,
} from '#/state/preferences/moderation-opts'
import {PostingAccountViewProvider} from './PostingAccountViewProvider'
import {useOtherViewerAccountDid, useViewerAccountDid} from './ViewerAccount'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

const mockOptsFor = jest.fn((did: DidString): ModerationOptsLoadable => ({
  status: 'ready',
  value: {userDid: did, prefs: {} as never, labelDefs: {}},
}))

jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: 'did:plc:alice'}}),
}))
jest.mock('#/state/preferences/moderation-opts', () => {
  const {createContext, useContext} =
    jest.requireActual<typeof import('react')>('react')
  const context = createContext<unknown>(undefined)
  return {
    moderationOptsOverrideContext: context,
    useModerationOptsOverride: () => useContext(context),
    useModerationOptsForAccount: (did: DidString) => mockOptsFor(did),
  }
})

function Probe() {
  const override = useModerationOptsOverride()
  return (
    <Text>
      {[
        `viewer:${useViewerAccountDid()}`,
        `other:${useOtherViewerAccountDid() ?? 'none'}`,
        `override:${
          override?.status === 'ready'
            ? override.value.userDid
            : (override?.status ?? 'none')
        }`,
      ].join(' ')}
    </Text>
  )
}

function setup(accountDid: DidString) {
  render(
    <PostingAccountViewProvider accountDid={accountDid} handle="poster.test">
      <Probe />
    </PostingAccountViewProvider>,
  )
}

describe('PostingAccountViewProvider', () => {
  it('shows content as the current account, with its own moderation', () => {
    setup(ALICE)
    expect(
      screen.getByText(`viewer:${ALICE} other:none override:none`),
    ).toBeTruthy()
  })

  it('shows content as another account, moderated with its settings', () => {
    setup(BOB)
    expect(
      screen.getByText(`viewer:${BOB} other:${BOB} override:${BOB}`),
    ).toBeTruthy()
  })

  it('holds the other account’s settings back while they load', () => {
    mockOptsFor.mockReturnValueOnce({status: 'loading'})
    setup(BOB)
    expect(
      screen.getByText(`viewer:${BOB} other:${BOB} override:loading`),
    ).toBeTruthy()
  })
})
