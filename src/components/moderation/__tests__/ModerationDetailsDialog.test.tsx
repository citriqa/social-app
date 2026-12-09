import {type ModerationCause} from '@bsky/sdk/moderation'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {render, screen} from '@testing-library/react-native'

import {ModerationDetailsDialog} from '../ModerationDetailsDialog'

const ALICE = 'did:plc:alice'
let mockOtherViewerAccount: {did: string; handle: string} | undefined

jest.mock('#/features/actAsOtherAccount/ViewerAccount', () => ({
  useOtherViewerAccount: () => mockOtherViewerAccount,
}))
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
}))
jest.mock('#/state/preferences/moderation-opts', () => {
  const {createContext} = jest.requireActual<typeof import('react')>('react')
  return {
    moderationOptsOverrideContext: createContext(undefined),
    useModerationOptsOverride: () => undefined,
  }
})
jest.mock('#/lib/moderation/useModerationCauseDescription', () => ({
  useModerationCauseDescription: () => ({
    name: 'Label',
    description: 'Labeled',
    source: 'labeler.test',
    isSubjectAccount: false,
  }),
}))
jest.mock('#/lib/hooks/useTimeAgo', () => ({useGetTimeAgo: () => () => ''}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({atoms: new Proxy({}, {get: () => ({})}), palette: {}}),
  useBreakpoints: () => ({gtPhone: true}),
  useGutters: () => ({}),
  web: () => undefined,
}))
jest.mock('#/components/Dialog', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  const pass = ({children}: {children?: React.ReactNode}) =>
    createElement(View, null, children)
  return {
    Outer: pass,
    ScrollableInner: pass,
    Handle: () => null,
    Close: () => null,
  }
})
jest.mock('#/components/Button', () => {
  const {Pressable, Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Button: ({children, label}: {children: React.ReactNode; label: string}) =>
      createElement(Pressable, {accessibilityLabel: label}, children),
    ButtonText: Text,
  }
})
jest.mock('#/components/Link', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    InlineLinkText: ({children}: {children: React.ReactNode}) =>
      createElement(Text, {testID: 'link'}, children),
  }
})
jest.mock('#/components/Admonition', () => ({Admonition: () => null}))
jest.mock('#/components/moderation/AppealForm', () => ({
  AppealForm: () => null,
}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})

// A label on a post of the current account, from a labeler.
const modcause = {
  type: 'label',
  source: {type: 'labeler', did: 'did:plc:labeler'},
  label: {
    src: 'did:plc:labeler',
    uri: `at://${ALICE}/app.bsky.feed.post/1`,
    val: 'spam',
    cts: '2026-01-01T00:00:00Z',
  },
} as unknown as ModerationCause

function setup() {
  i18n.loadAndActivate({locale: 'en', messages: {}})
  render(
    <I18nProvider i18n={i18n}>
      <ModerationDetailsDialog control={{} as never} modcause={modcause} />
    </I18nProvider>,
  )
}

it('offers the current account an appeal and the labeler’s profile', () => {
  mockOtherViewerAccount = undefined
  setup()
  expect(screen.getByLabelText('Appeal this label')).toBeTruthy()
  expect(screen.getByTestId('link')).toBeTruthy()
})

/*
 * The causes are another account's, so neither appealing nor navigating as
 * the current account fits them.
 */
it('acts as no account when the content was read as another one', () => {
  mockOtherViewerAccount = {did: 'did:plc:bob', handle: 'bob.test'}
  setup()
  expect(screen.queryByLabelText('Appeal this label')).toBeNull()
  expect(screen.queryByTestId('link')).toBeNull()
})
