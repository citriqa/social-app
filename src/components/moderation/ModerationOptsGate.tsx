import {type StyleProp, View, type ViewStyle} from 'react-native'
import {Trans} from '@lingui/react/macro'

import {sanitizeHandle} from '#/lib/strings/handles'
import {useModerationOptsOverride} from '#/state/preferences/moderation-opts'
import {atoms as a, useTheme} from '#/alf'
import * as Admonition from '#/components/Admonition'
import {useOtherViewerAccount} from '#/features/actAsOtherAccount/viewerAccountContext'

/**
 * Renders its children once the moderation settings that apply to them are
 * ready. Under a moderation settings override, such as the composer's while
 * posting as another account, consumers get no settings until it is ready and
 * would show their content unmoderated, so a placeholder stands in for it, or,
 * if the settings could not be read, an explanation. Retrying is left to
 * whoever provides the override, once for everything it holds back (the
 * composer's `PostingModerationOptsNotice`), rather than repeated here for
 * each piece of content.
 */
export function ModerationOptsGate({
  children,
  style,
}: {
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
}) {
  const override = useModerationOptsOverride()
  if (!override || override.status === 'ready') {
    return <>{children}</>
  }
  if (override.status === 'loading') {
    return <ModerationPlaceholder style={style} />
  }
  return <Failed style={style} />
}

/**
 * Stands in for content while it, or what it is moderated with, loads.
 */
export function ModerationPlaceholder({style}: {style?: StyleProp<ViewStyle>}) {
  const t = useTheme()
  return (
    <View
      testID="moderationOptsGateLoading"
      style={[
        a.w_full,
        a.rounded_md,
        t.atoms.bg_contrast_25,
        {height: 68},
        style,
      ]}
    />
  )
}

function Failed({style}: {style?: StyleProp<ViewStyle>}) {
  // Whose settings they are, unless they were made up (see `DebugMod`).
  const otherViewerAccount = useOtherViewerAccount()
  const handle = otherViewerAccount
    ? sanitizeHandle(otherViewerAccount.handle, '@')
    : undefined
  return (
    <Admonition.Admonition type="warning" style={style}>
      {handle ? (
        <Trans>
          Hidden because the moderation settings of {handle} couldn’t be loaded.
        </Trans>
      ) : (
        <Trans>
          Hidden because the moderation settings couldn’t be loaded.
        </Trans>
      )}
    </Admonition.Admonition>
  )
}
