import {fireEvent, render} from '@testing-library/react-native'

import {PostControlButton} from './PostControlButton'

jest.mock('#/lib/haptics', () => ({
  useHaptics: () => ({tap: jest.fn(), longPress: jest.fn()}),
}))
jest.mock('#/components/Button', () => {
  const {Pressable} = require('react-native')
  return {
    Button: ({children: _, ...props}: {children: unknown}) => (
      <Pressable testID="button" {...props} />
    ),
  }
})
jest.mock('#/alf', () => ({
  atoms: {},
  useTheme: () => ({palette: {}, atoms: {}}),
}))

describe('PostControlButton', () => {
  it('offers its long press to screen readers as a named action', () => {
    const onLongPress = jest.fn()
    const screen = render(
      <PostControlButton
        label="Like"
        onLongPress={onLongPress}
        longPressLabel="Like as…">
        {null as never}
      </PostControlButton>,
    )
    const button = screen.getByTestId('button')

    expect(button.props.accessibilityActions).toEqual([
      {name: 'longpress', label: 'Like as…'},
    ])
    fireEvent(button, 'accessibilityAction', {
      nativeEvent: {actionName: 'longpress'},
    })
    expect(onLongPress).toHaveBeenCalledTimes(1)
  })

  it('offers no action without a long press', () => {
    const screen = render(
      <PostControlButton label="Like" longPressLabel="Like as…">
        {null as never}
      </PostControlButton>,
    )

    expect(screen.getByTestId('button').props.accessibilityActions).toBe(
      undefined,
    )
  })
})
