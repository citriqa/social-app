import {type ViewStyle} from 'react-native'

import {IS_WEB} from '#/env'

const inertStyle: ViewStyle = {pointerEvents: 'none'}

/**
 * Props that make what a view shows out of reach while it stays visible:
 * taps pass through it, and neither keyboard focus nor screen readers reach
 * it. For previews that must not open what they show. Spread them on the view,
 * putting `style` after its own.
 */
export function getInertProps(inert: boolean) {
  return {
    style: inert ? inertStyle : undefined,
    accessibilityElementsHidden: inert,
    importantForAccessibility: inert
      ? ('no-hide-descendants' as const)
      : ('auto' as const),
    ref: IS_WEB
      ? (node: unknown) => {
          // On web the view is a DOM element, which `inert` takes out of focus.
          const element = node as {
            toggleAttribute?: (name: string, force: boolean) => void
          } | null
          element?.toggleAttribute?.('inert', inert)
        }
      : undefined,
  }
}
