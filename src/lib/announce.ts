import {AccessibilityInfo} from 'react-native'

import {IS_IOS} from '#/env'

/**
 * Has VoiceOver read `message` once it finishes what it is reading. Screen
 * readers on Android and web announce live regions, toasts included, but iOS
 * has no live regions, so what appears away from VoiceOver's focus, such as a
 * toast or a notice, is announced this way. Does nothing on other platforms,
 * nor while VoiceOver is off.
 */
export function announceForVoiceOver(message: string) {
  if (IS_IOS && message) {
    AccessibilityInfo.announceForAccessibilityWithOptions(message, {
      queue: true,
    })
  }
}
