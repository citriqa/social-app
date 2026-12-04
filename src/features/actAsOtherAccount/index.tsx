import {useRef, useState} from 'react'
import {View} from 'react-native'
import {Trans, useLingui} from '@lingui/react/macro'

import {sanitizeDisplayName} from '#/lib/strings/display-names'
import {isNetworkError} from '#/lib/strings/errors'
import {sanitizeHandle} from '#/lib/strings/handles'
import {logger} from '#/logger'
import {useProfilesQuery} from '#/state/queries/profile'
import {type SessionAccount, useOtherSignedInAccounts} from '#/state/session'
import {UserAvatar} from '#/view/com/util/UserAvatar'
import {atoms as a, useTheme} from '#/alf'
import {Button, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import * as Toast from '#/components/Toast'
import {Text} from '#/components/Typography'
import {type app} from '#/lexicons'
import {
  type PostInteractionAsAccountKind,
  PostNotVisibleToAccountError,
  usePostInteractionAsAccountMutation,
} from './usePostInteractionAsAccountMutation'

/**
 * Like, repost or save a post as another signed-in account, for the long press
 * of the like, repost and bookmark buttons.
 *
 * With a single other account the action runs straight away; with several, a
 * dialog asks which account to use. `start` is `undefined` when there is no
 * other signed-in account, so callers can leave the long press unbound.
 */
export function useActAsOtherAccount({
  post,
}: {
  post: {uri: string; cid: string}
}) {
  const {t: l} = useLingui()
  const otherAccounts = useOtherSignedInAccounts()
  const control = Dialog.useDialogControl()
  const [kind, setKind] = useState<PostInteractionAsAccountKind>('like')
  const {mutate} = usePostInteractionAsAccountMutation()
  /*
   * Each toggle reads the account's state before writing, so a second press
   * before the first lands would create a duplicate record. A ref, because
   * mutation state only updates on the next render.
   */
  const isRunningRef = useRef(false)

  const successMessage = (
    actionKind: PostInteractionAsAccountKind,
    active: boolean,
    handle: string,
  ) => {
    switch (actionKind) {
      case 'like':
        return active ? l`Liked as ${handle}` : l`Removed like as ${handle}`
      case 'repost':
        return active
          ? l`Reposted as ${handle}`
          : l`Removed repost as ${handle}`
      case 'bookmark':
        return active
          ? l`Saved as ${handle}`
          : l`Removed from saved posts as ${handle}`
    }
  }

  const failureMessage = (
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ) => {
    switch (actionKind) {
      case 'like':
        return l`Couldn’t update like as ${handle}`
      case 'repost':
        return l`Couldn’t update repost as ${handle}`
      case 'bookmark':
        return l`Couldn’t update saved posts as ${handle}`
    }
  }

  const run = (
    account: SessionAccount,
    actionKind: PostInteractionAsAccountKind,
  ) => {
    const handle = sanitizeHandle(account.handle, '@')
    isRunningRef.current = true
    mutate(
      {account, kind: actionKind, post},
      {
        onSettled: () => {
          isRunningRef.current = false
        },
        onSuccess: ({active}) => {
          Toast.show(successMessage(actionKind, active, handle))
        },
        onError: error => {
          if (error instanceof PostNotVisibleToAccountError) {
            Toast.show(l`This post isn’t available to ${handle}`, {
              type: 'error',
            })
            return
          }
          Toast.show(failureMessage(actionKind, handle), {type: 'error'})
          if (!isNetworkError(error)) {
            logger.error('actAsOtherAccount: interaction failed', {
              kind: actionKind,
              safeMessage: error,
            })
          }
        },
      },
    )
  }

  const start = (actionKind: PostInteractionAsAccountKind) => {
    if (isRunningRef.current) {
      return
    }
    if (otherAccounts.length === 1) {
      run(otherAccounts[0], actionKind)
    } else {
      setKind(actionKind)
      control.open()
    }
  }

  const dialog =
    otherAccounts.length > 1 ? (
      <ActAsAccountDialog
        control={control}
        kind={kind}
        accounts={otherAccounts}
        onSelectAccount={account => run(account, kind)}
      />
    ) : null

  return {
    start: otherAccounts.length > 0 ? start : undefined,
    dialog,
  }
}

export function ActAsAccountDialog({
  control,
  kind,
  accounts,
  onSelectAccount,
}: {
  control: Dialog.DialogControlProps
  kind: PostInteractionAsAccountKind
  accounts: SessionAccount[]
  onSelectAccount: (account: SessionAccount) => void
}) {
  return (
    <Dialog.Outer control={control} nativeOptions={{preventExpansion: true}}>
      <Dialog.Handle />
      <ActAsAccountDialogInner
        kind={kind}
        accounts={accounts}
        onSelectAccount={onSelectAccount}
      />
    </Dialog.Outer>
  )
}

function ActAsAccountDialogInner({
  kind,
  accounts,
  onSelectAccount,
}: {
  kind: PostInteractionAsAccountKind
  accounts: SessionAccount[]
  onSelectAccount: (account: SessionAccount) => void
}) {
  const {t: l} = useLingui()
  const control = Dialog.useDialogContext()
  const {data: profiles} = useProfilesQuery({
    handles: accounts.map(account => account.did),
  })

  const title =
    kind === 'like'
      ? l`Like as…`
      : kind === 'repost'
        ? l`Repost as…`
        : l`Save as…`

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
  onPress,
}: {
  account: SessionAccount
  profile?: app.bsky.actor.defs.ProfileViewDetailed
  onPress: () => void
}) {
  const t = useTheme()
  const handle = sanitizeHandle(account.handle, '@')
  return (
    <Button
      testID={`actAsAccountBtn-${account.handle}`}
      label={handle}
      onPress={onPress}
      style={[a.justify_start, a.px_md, a.py_sm, a.gap_md, a.rounded_md]}
      size="large"
      variant="ghost"
      color="secondary">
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
    </Button>
  )
}
