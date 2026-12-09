import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {fireEvent, render, screen} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {PostingModerationOptsNotice} from './PostingModerationOptsNotice'

let mockOverride: ModerationOptsLoadable | undefined

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOptsOverride: () => mockOverride,
}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
}))
jest.mock('#/components/Admonition', () => {
  const {Pressable, Text, View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  const pass = (props: object) => createElement(View, props)
  return {
    Outer: pass,
    Row: pass,
    Content: pass,
    Text: (props: object) => createElement(Text, props),
    Icon: () => null,
    Button: (props: object) => createElement(Pressable, props),
  }
})
jest.mock('#/state/a11y', () => ({
  useA11y: () => ({screenReaderEnabled: false}),
}))
jest.mock('#/components/Button', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {ButtonText: Text}
})

function setup(override: ModerationOptsLoadable | undefined) {
  mockOverride = override
  i18n.loadAndActivate({locale: 'en', messages: {}})
  return render(
    <I18nProvider i18n={i18n}>
      <PostingModerationOptsNotice handle="bob.test" />
    </I18nProvider>,
  )
}

describe('PostingModerationOptsNotice', () => {
  it('shows nothing when posting as the current account', () => {
    setup(undefined)
    expect(screen.queryByTestId('composerModerationOptsRetry')).toBeNull()
  })

  it('shows nothing while the settings load or once they have', () => {
    setup({status: 'loading'})
    expect(screen.queryByTestId('composerModerationOptsRetry')).toBeNull()
    setup({status: 'ready', value: {} as never})
    expect(screen.queryByTestId('composerModerationOptsRetry')).toBeNull()
  })

  it('names the account and retries when the settings fail to load', () => {
    const retry = jest.fn()
    setup({status: 'error', error: new Error('offline'), retry})

    expect(screen.getByText(/@bob\.test/)).toBeTruthy()
    fireEvent.press(screen.getByTestId('composerModerationOptsRetry'))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('is in a live region, so it is announced when it appears', () => {
    setup({status: 'error', error: new Error('offline'), retry: jest.fn()})

    let node: ReturnType<typeof screen.getByTestId> | null = screen.getByTestId(
      'composerModerationOptsRetry',
    )
    while (node && node.props['aria-live'] !== 'polite') {
      node = node.parent
    }
    expect(node).not.toBeNull()
  })

  it('keeps Retry, which has focus, while it retries', () => {
    const retry = jest.fn()
    const {rerender} = setup({
      status: 'error',
      error: new Error('offline'),
      retry,
    })
    fireEvent.press(screen.getByTestId('composerModerationOptsRetry'))

    mockOverride = {status: 'loading'}
    rerender(
      <I18nProvider i18n={i18n}>
        <PostingModerationOptsNotice handle="bob.test" />
      </I18nProvider>,
    )
    expect(screen.getByTestId('composerModerationOptsRetry')).toBeTruthy()
    fireEvent.press(screen.getByTestId('composerModerationOptsRetry'))
    expect(retry).toHaveBeenCalledTimes(1)

    mockOverride = {status: 'ready', value: {} as never}
    rerender(
      <I18nProvider i18n={i18n}>
        <PostingModerationOptsNotice handle="bob.test" />
      </I18nProvider>,
    )
    expect(screen.queryByTestId('composerModerationOptsRetry')).toBeNull()
  })
})
