import {Text} from 'react-native'
import {type ModerationUI} from '@bsky/sdk/moderation'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {fireEvent, render, screen} from '@testing-library/react-native'

import {ContentHider, InertContentProvider} from '../ContentHider'

jest.mock('react-native-reanimated', () => {
  const {View} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {__esModule: true, default: {View}, FadeIn: {}, LinearTransition: {}}
})
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({
    atoms: new Proxy({}, {get: () => ({})}),
    palette: {},
  }),
  useBreakpoints: () => ({gtMobile: false}),
  native: () => undefined,
  web: () => undefined,
}))
jest.mock('#/components/Button', () => {
  const {Pressable} =
    jest.requireActual<typeof import('react-native')>('react-native')
  const {createElement} = jest.requireActual<typeof import('react')>('react')
  return {
    Button: ({
      children,
      label,
      ...props
    }: {
      children: (state: object) => React.ReactNode
      label: string
    }) =>
      createElement(
        Pressable,
        {...props, accessibilityLabel: label},
        children({}),
      ),
  }
})
jest.mock('#/components/Typography', () => {
  const {Text: RNText} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text: RNText}
})
jest.mock('#/components/moderation/ModerationDetailsDialog', () => ({
  ModerationDetailsDialog: () => null,
  useModerationDetailsDialogControl: () => ({open: jest.fn()}),
}))
jest.mock('#/lib/moderation/useModerationCauseDescription', () => ({
  useModerationCauseDescription: () => ({
    name: 'Muted',
    icon: () => null,
    isSubjectAccount: false,
  }),
}))
jest.mock('#/lib/moderation/useGlobalLabelStrings', () => ({
  useGlobalLabelStrings: () => ({}),
}))
jest.mock('#/state/preferences', () => ({
  useLabelDefinitions: () => ({labelDefs: {}}),
}))

const blurred = {
  blur: true,
  blurs: [{type: 'muted', source: {type: 'user'}, priority: 6}],
  alert: false,
  alerts: [],
  inform: false,
  informs: [],
  filter: false,
  filters: [],
  noOverride: false,
} as unknown as ModerationUI

/**
 * Whether presses, keyboard focus and screen readers all pass `node` by: an
 * ancestor of it takes it out of each.
 */
function isInert(node: ReturnType<typeof screen.getByText>) {
  let blocksPresses = false
  let hidesFromScreenReaders = false
  for (let parent = node.parent; parent; parent = parent.parent) {
    const style = [parent.props?.style].flat(Infinity) as (
      {pointerEvents?: string} | false | undefined
    )[]
    blocksPresses ||= style.some(s => s && s.pointerEvents === 'none')
    hidesFromScreenReaders ||=
      parent.props?.accessibilityElementsHidden === true &&
      parent.props?.importantForAccessibility === 'no-hide-descendants'
  }
  return blocksPresses && hidesFromScreenReaders
}

function setup(modui: ModerationUI | undefined) {
  i18n.loadAndActivate({locale: 'en', messages: {}})
  render(
    <I18nProvider i18n={i18n}>
      <InertContentProvider>
        <ContentHider modui={modui}>
          <Text>Content</Text>
        </ContentHider>
      </InertContentProvider>
    </I18nProvider>,
  )
}

describe('ContentHider in inert content', () => {
  it('keeps its controls pressable and what it reveals inert', () => {
    setup(blurred)

    const show = screen.getByLabelText('Muted')
    expect(isInert(show)).toBe(false)
    fireEvent.press(show, {preventDefault() {}, stopPropagation() {}})
    expect(
      isInert(screen.getByText('Content', {includeHiddenElements: true})),
    ).toBe(true)
  })

  it('keeps content it does not hide inert', () => {
    setup(undefined)

    expect(
      isInert(screen.getByText('Content', {includeHiddenElements: true})),
    ).toBe(true)
  })
})
