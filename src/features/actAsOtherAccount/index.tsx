import {useRef, useState} from 'react'
import {useLingui} from '@lingui/react/macro'

import {isNetworkError} from '#/lib/strings/errors'
import {sanitizeHandle} from '#/lib/strings/handles'
import {logger} from '#/logger'
import {type SessionAccount, useOtherSignedInAccounts} from '#/state/session'
import * as Dialog from '#/components/Dialog'
import * as Toast from '#/components/Toast'
import {AccountPickerDialog} from './AccountPickerDialog'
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
  ): string => {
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
  ): string => {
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

  const dialogTitle =
    kind === 'like'
      ? l`Like as…`
      : kind === 'repost'
        ? l`Repost as…`
        : l`Save as…`

  const dialog =
    otherAccounts.length > 1 ? (
      <AccountPickerDialog
        control={control}
        title={dialogTitle}
        accounts={otherAccounts}
        onSelectAccount={account => run(account, kind)}
      />
    ) : null

  return {
    start: otherAccounts.length > 0 ? start : undefined,
    dialog,
  }
}

export {AccountPickerDialog} from './AccountPickerDialog'
export {type PostingAccount, usePostingAccount} from './usePostingAccount'
