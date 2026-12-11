import {useEffect, useRef} from 'react'
import {type StyleProp, View, type ViewStyle} from 'react-native'

import {announceForVoiceOver} from '#/lib/announce'

/**
 * Has screen readers announce what appears inside it, such as a notice that
 * shows up while the user is elsewhere on the screen. Keep it rendered and
 * change its children: a live region only announces changes to content it
 * already holds.
 */
export function LiveRegion({
  message,
  style,
  children,
}: {
  /**
   * What the children say, announced on iOS, which has no live regions,
   * whenever it changes. Empty when there is nothing to announce.
   */
  message: string
  style?: StyleProp<ViewStyle>
  children?: React.ReactNode
}) {
  const previousMessage = useRef(message)

  useEffect(() => {
    if (message !== previousMessage.current) {
      announceForVoiceOver(message)
    }
    previousMessage.current = message
  }, [message])

  return (
    <View aria-live="polite" style={style}>
      {children}
    </View>
  )
}
