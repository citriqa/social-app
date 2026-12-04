import {View} from 'react-native'
import {Trans, useLingui} from '@lingui/react/macro'

import {sanitizeDisplayName} from '#/lib/strings/display-names'
import {sanitizeHandle} from '#/lib/strings/handles'
import {useProfilesQuery} from '#/state/queries/profile'
import {type SessionAccount} from '#/state/session'
import {UserAvatar} from '#/view/com/util/UserAvatar'
import {atoms as a, useTheme} from '#/alf'
import {Button, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import {CheckThick_Stroke2_Corner0_Rounded as CheckIcon} from '#/components/icons/Check'
import {Text} from '#/components/Typography'
import {type app} from '#/lexicons'

/**
 * Pick one of the signed-in accounts to perform a single action as, without
 * switching the app to it.
 */
export function AccountPickerDialog({
  control,
  title,
  accounts,
  selectedDid,
  onSelectAccount,
}: {
  control: Dialog.DialogControlProps
  title: string
  accounts: SessionAccount[]
  /** The account the action would currently be performed as, if shown. */
  selectedDid?: string
  onSelectAccount: (account: SessionAccount) => void
}) {
  return (
    <Dialog.Outer control={control} nativeOptions={{preventExpansion: true}}>
      <Dialog.Handle />
      <AccountPickerDialogInner
        title={title}
        accounts={accounts}
        selectedDid={selectedDid}
        onSelectAccount={onSelectAccount}
      />
    </Dialog.Outer>
  )
}

function AccountPickerDialogInner({
  title,
  accounts,
  selectedDid,
  onSelectAccount,
}: {
  title: string
  accounts: SessionAccount[]
  selectedDid?: string
  onSelectAccount: (account: SessionAccount) => void
}) {
  const {t: l} = useLingui()
  const control = Dialog.useDialogContext()
  const {data: profiles} = useProfilesQuery({
    handles: accounts.map(account => account.did),
  })

  return (
    <Dialog.ScrollableInner label={title}>
      <View style={[a.gap_lg]}>
        <Text style={[a.text_xl, a.font_semi_bold]}>{title}</Text>
        <View style={[a.gap_xs]}>
          {accounts.map(account => (
            <AccountButton
              key={account.did}
              account={account}
              profile={profiles?.profiles.find(p => p.did === account.did)}
              isSelected={account.did === selectedDid}
              onPress={() => control.close(() => onSelectAccount(account))}
            />
          ))}
        </View>
        <Button
          label={l`Cancel`}
          onPress={() => control.close()}
          size="large"
          color="secondary">
          <ButtonText>
            <Trans>Cancel</Trans>
          </ButtonText>
        </Button>
      </View>
    </Dialog.ScrollableInner>
  )
}

function AccountButton({
  account,
  profile,
  isSelected,
  onPress,
}: {
  account: SessionAccount
  profile?: app.bsky.actor.defs.ProfileViewDetailed
  isSelected: boolean
  onPress: () => void
}) {
  const t = useTheme()
  const {t: l} = useLingui()
  const handle = sanitizeHandle(account.handle, '@')
  return (
    <Button
      testID={`accountPickerBtn-${account.handle}`}
      label={
        isSelected
          ? l({
              message: `${handle} (selected)`,
              comment:
                'Accessibility label for the currently selected account in the account picker',
            })
          : handle
      }
      onPress={onPress}
      style={[a.justify_start, a.px_md, a.py_sm, a.gap_md, a.rounded_md]}
      size="large"
      color="secondary"
      variant="ghost">
      <UserAvatar
        avatar={profile?.avatar}
        size={40}
        type={profile?.associated?.labeler ? 'labeler' : 'user'}
      />
      <View style={[a.flex_1, a.gap_2xs]}>
        <Text
          emoji
          style={[a.font_semi_bold, a.text_md, a.leading_tight]}
          numberOfLines={1}>
          {sanitizeDisplayName(profile?.displayName || account.handle)}
        </Text>
        <Text
          style={[a.text_sm, a.leading_tight, t.atoms.text_contrast_medium]}
          numberOfLines={1}>
          {handle}
        </Text>
      </View>
      {isSelected && (
        <View
          style={[
            a.rounded_full,
            a.justify_center,
            a.align_center,
            {width: 20, height: 20, backgroundColor: t.palette.positive_500},
          ]}>
          <CheckIcon size="xs" style={[{color: t.palette.white}]} />
        </View>
      )}
    </Button>
  )
}
