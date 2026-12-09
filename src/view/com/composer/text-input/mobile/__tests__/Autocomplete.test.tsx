import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {render, screen} from '@testing-library/react-native'

import {type ModerationOptsLoadable} from '#/state/preferences/moderation-opts'
import {Autocomplete} from '../Autocomplete'

let mockOverride: ModerationOptsLoadable | undefined

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOptsOverride: () => mockOverride,
}))
// Suggestions are withheld upstream until the override is ready.
jest.mock('#/state/queries/actor-autocomplete', () => ({
  useActorAutocompleteQuery: () => ({data: [], isFetching: false}),
}))
jest.mock('react-native-reanimated', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {
    __esModule: true,
    default: {View},
    FadeInDown: {duration: () => undefined},
    FadeOut: {duration: () => undefined},
  }
})
jest.mock('#/lib/custom-animations/PressableScale', () => ({
  PressableScale: () => null,
}))
jest.mock('#/view/com/util/UserAvatar', () => ({UserAvatar: () => null}))
jest.mock('#/components/ProfileBadges', () => ({ProfileBadges: () => null}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  platform: () => undefined,
  useTheme: () => ({atoms: new Proxy({}, {get: () => ({})})}),
}))

function setup(override: ModerationOptsLoadable | undefined) {
  mockOverride = override
  i18n.loadAndActivate({locale: 'en', messages: {}})
  return render(
    <I18nProvider i18n={i18n}>
      <Autocomplete accountDid="did:plc:bob" prefix="car" onSelect={() => {}} />
    </I18nProvider>,
  )
}

describe('Autocomplete', () => {
  it('says when nothing matches', () => {
    setup(undefined)
    expect(screen.getByText('No result')).toBeTruthy()
  })

  it('is loading while the posting account’s settings load', () => {
    setup({status: 'loading'})
    expect(screen.getByText('Loading...')).toBeTruthy()
  })

  it('shows nothing when those settings failed to load', () => {
    setup({status: 'error', error: new Error('offline'), retry: () => {}})
    expect(screen.queryByText('No result')).toBeNull()
    expect(screen.queryByText('Loading...')).toBeNull()
  })
})
