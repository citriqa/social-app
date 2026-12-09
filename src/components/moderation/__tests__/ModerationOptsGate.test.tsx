import {Text} from 'react-native'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {render, screen} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {ModerationOptsGate} from '../ModerationOptsGate'

let mockOverride: ModerationOptsLoadable | undefined

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOptsOverride: () => mockOverride,
}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({atoms: new Proxy({}, {get: () => ({})})}),
}))
jest.mock('#/components/Admonition', () => {
  const {Text: RNText} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Admonition: (props: object) => createElement(RNText, props),
  }
})

function setup(override: ModerationOptsLoadable | undefined) {
  mockOverride = override
  i18n.loadAndActivate({locale: 'en', messages: {}})
  return render(
    <I18nProvider i18n={i18n}>
      <ModerationOptsGate>
        <Text>content</Text>
      </ModerationOptsGate>
    </I18nProvider>,
  )
}

describe('ModerationOptsGate', () => {
  it('shows its content without an override', () => {
    setup(undefined)
    expect(screen.getByText('content')).toBeTruthy()
  })

  it('shows its content once the override is ready', () => {
    setup({status: 'ready', value: {userDid: undefined, prefs: {} as never}})
    expect(screen.getByText('content')).toBeTruthy()
  })

  it('holds its content back while the override loads', () => {
    setup({status: 'loading'})
    expect(screen.queryByText('content')).toBeNull()
    expect(screen.getByTestId('moderationOptsGateLoading')).toBeTruthy()
  })

  it('holds its content back once the override failed, leaving the retry to its provider', () => {
    /*
     * The composer offers the one retry for everything it holds back (see
     * `PostingModerationOptsNotice`), so each gate does not repeat it.
     */
    setup({status: 'error', error: new Error('offline'), retry: jest.fn()})
    expect(screen.queryByText('content')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
