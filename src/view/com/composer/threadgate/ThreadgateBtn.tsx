import {useEffect, useState} from 'react'
import {Keyboard, type StyleProp, type ViewStyle} from 'react-native'
import {type AnimatedStyle} from 'react-native-reanimated'
import {type DidString} from '@atproto/syntax'
import {Trans, useLingui} from '@lingui/react/macro'
import deepEqual from 'fast-deep-equal'

import {isNetworkError} from '#/lib/strings/errors'
import {sanitizeHandle} from '#/lib/strings/handles'
import {logger} from '#/logger'
import {
  usePostInteractionSettingsMutation,
  usePostInteractionSettingsQuery,
} from '#/state/queries/post-interaction-settings'
import {
  type ThreadgateAllowUISetting,
  threadgateAllowUISettingToAllowRecordValue,
} from '#/state/queries/threadgate'
import {useOtherAccountDid} from '#/state/session/useOtherAccountDid'
import {
  createInteractionGates,
  withoutOthersLists,
} from '#/view/com/composer/state/composer'
import {Button, ButtonIcon, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import {PostInteractionSettingsControlledDialog} from '#/components/dialogs/PostInteractionSettingsDialog'
import {TinyChevronBottom_Stroke2_Corner0_Rounded as TinyChevronIcon} from '#/components/icons/Chevron'
import {Earth_Stroke2_Corner0_Rounded as EarthIcon} from '#/components/icons/Globe'
import {Group3_Stroke2_Corner0_Rounded as GroupIcon} from '#/components/icons/Group'
import * as Toast from '#/components/Toast'
import * as Tooltip from '#/components/Tooltip'
import {useAnalytics} from '#/analytics'
import {IS_NATIVE} from '#/env'
import {type app} from '#/lexicons'
import {useThreadgateNudged} from '#/storage/hooks/threadgate-nudged'

export function ThreadgateBtn({
  accountDid,
  accountHandle,
  postgate,
  onChangePostgate,
  threadgateAllowUISettings,
  onChangeThreadgateAllowUISettings,
  onSave,
}: {
  /** The account the post will be published as. */
  accountDid: DidString
  /** Its handle. */
  accountHandle: string

  postgate: app.bsky.feed.postgate.Main
  onChangePostgate: (v: app.bsky.feed.postgate.Main) => void

  threadgateAllowUISettings: ThreadgateAllowUISetting[]
  onChangeThreadgateAllowUISettings: (v: ThreadgateAllowUISetting[]) => void
  /** The dialog was saved, which chooses both the reply and quote settings. */
  onSave: () => void

  style?: StyleProp<AnimatedStyle<ViewStyle>>
}) {
  const {t: l} = useLingui()
  const ax = useAnalytics()
  const control = Dialog.useDialogControl()
  const [threadgateNudged, setThreadgateNudged] = useThreadgateNudged()
  const [showTooltip, setShowTooltip] = useState(false)
  // eslint-disable-next-line react/hook-use-state
  const [tooltipWasShown] = useState(!threadgateNudged)

  useEffect(() => {
    if (!threadgateNudged) {
      const timeout = setTimeout(() => {
        setShowTooltip(true)
      }, 1000)
      return () => clearTimeout(timeout)
    }
  }, [threadgateNudged])

  const onDismissTooltip = (visible: boolean) => {
    if (visible) return
    setThreadgateNudged(true)
    setShowTooltip(false)
  }

  const otherAccountDid = useOtherAccountDid(accountDid)
  const postInteractionSettings = usePostInteractionSettingsQuery({
    accountDid,
  })
  /*
   * The account's defaults, to tell whether the settings differ from them and
   * so could be saved as new ones. That is not offered until they load.
   */
  const defaults =
    postInteractionSettings.status === 'ready'
      ? postInteractionSettings.value
      : undefined
  const [persist, setPersist] = useState(false)

  const onPress = () => {
    ax.metric('composer:threadgate:open', {
      nudged: tooltipWasShown,
    })

    if (IS_NATIVE && Keyboard.isVisible()) {
      Keyboard.dismiss()
    }

    setShowTooltip(false)
    setThreadgateNudged(true)

    control.open()
  }

  const defaultGates = defaults ? createInteractionGates(defaults) : undefined
  const isDirty =
    !!defaultGates &&
    (!deepEqual(threadgateAllowUISettings, defaultGates.threadgate) ||
      !deepEqual(
        postgate.embeddingRules,
        defaultGates.postgate.embeddingRules ?? [],
      ))

  const {mutate: persistChanges, isPending: isSaving} =
    usePostInteractionSettingsMutation({
      accountDid,
      onError: err => {
        if (!isNetworkError(err)) {
          logger.error('Failed to persist threadgate settings', {
            safeMessage: err,
          })
        }
      },
      onSettled: () => {
        control.close(() => {
          setPersist(false)
        })
      },
    })

  const anyoneCanReply =
    threadgateAllowUISettings.length === 1 &&
    threadgateAllowUISettings[0].type === 'everybody'
  const anyoneCanQuote =
    !postgate.embeddingRules || postgate.embeddingRules.length === 0
  const anyoneCanInteract = anyoneCanReply && anyoneCanQuote
  const label = anyoneCanInteract
    ? l`Anyone can interact`
    : l`Interaction limited`

  return (
    <>
      <Tooltip.Outer
        modal={false}
        visible={showTooltip}
        onVisibleChange={onDismissTooltip}
        position="top">
        <Tooltip.Target>
          <Button
            color={showTooltip ? 'primary_subtle' : 'secondary'}
            size="small"
            testID="openReplyGateButton"
            onPress={onPress}
            label={label}
            accessibilityHint={l`Opens a dialog to choose who can interact with this post`}>
            <ButtonIcon icon={anyoneCanInteract ? EarthIcon : GroupIcon} />
            <ButtonText numberOfLines={1} maxFontSizeMultiplier={2}>
              {label}
            </ButtonText>
            <ButtonIcon icon={TinyChevronIcon} size="2xs" />
          </Button>
        </Tooltip.Target>
        <Tooltip.BubbleText
          label={l`Psst! You can edit who can interact with this post.`}>
          <Trans>Psst! You can edit who can interact with this post.</Trans>
        </Tooltip.BubbleText>
      </Tooltip.Outer>
      <PostInteractionSettingsControlledDialog
        control={control}
        onSave={() => {
          if (
            persist &&
            otherAccountDid &&
            withoutOthersLists(threadgateAllowUISettings, otherAccountDid)
              .removedListCount > 0
          ) {
            /*
             * Another account's defaults would name a list it doesn't own,
             * tying it to the list's owner.
             */
            const handle = sanitizeHandle(accountHandle, '@')
            Toast.show(
              l`Who can reply includes a list that ${handle} doesn’t own, so it can’t be saved as ${handle}’s default.`,
              {type: 'error'},
            )
            return
          }
          onSave()
          if (persist) {
            persistChanges({
              threadgateAllowRules: threadgateAllowUISettingToAllowRecordValue(
                threadgateAllowUISettings,
              ),
              postgateEmbeddingRules: postgate.embeddingRules ?? [],
            })
          } else {
            control.close()
          }
        }}
        isSaving={isSaving}
        postgate={postgate}
        onChangePostgate={onChangePostgate}
        threadgateAllowUISettings={threadgateAllowUISettings}
        onChangeThreadgateAllowUISettings={onChangeThreadgateAllowUISettings}
        isDirty={isDirty}
        /*
         * Whether the settings are the defaults, or could be saved as them,
         * isn't known until the defaults load; if they can't, the dialog says
         * so.
         */
        persist={defaults ? persist : undefined}
        onChangePersist={setPersist}
        isPersistUnavailable={postInteractionSettings.status === 'error'}
        accountDid={accountDid}
        otherAccountHandle={otherAccountDid ? accountHandle : undefined}
      />
    </>
  )
}
