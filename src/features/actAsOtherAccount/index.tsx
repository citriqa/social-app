import {useState} from 'react'
import {useLingui} from '@lingui/react/macro'

import {isNetworkError} from '#/lib/strings/errors'
import {sanitizeHandle} from '#/lib/strings/handles'
import {logger} from '#/logger'
import {
  type PostInteractionAsAccountKind,
  PostNotVisibleToAccountError,
  usePostInteractionAsAccountMutation,
} from '#/state/queries/post'
import {
  SecondaryAccountSignedOutError,
  type SessionAccount,
  useOtherSignedInAccounts,
} from '#/state/session'
import * as Dialog from '#/components/Dialog'
import {AccountPickerDialog} from '#/components/dialogs/SwitchAccount'
import * as Toast from '#/components/Toast'
import {type Metrics, useAnalytics} from '#/analytics'
import {type app} from '#/lexicons'

/**
 * Like, repost or save a post as another signed-in account, for the long press
 * of the like, repost and bookmark buttons. `start` opens a picker of the other
 * signed-in accounts, even when there is only one, so a long press while
 * scrolling never acts by itself. `start` is `undefined` when there is no
 * other signed-in account, so callers can leave the long press unbound.
 */
export function useActAsOtherAccount({
  post,
  logContext,
  feedDescriptor,
}: {
  post: Pick<app.bsky.feed.defs.PostView, 'uri' | 'cid' | 'author'>
  logContext: Metrics['post:actAsAccount:open']['logContext']
  feedDescriptor?: string
}) {
  const {t: l} = useLingui()
  const ax = useAnalytics()
  const otherAccounts = useOtherSignedInAccounts()
  const control = Dialog.useDialogControl()
  const [kind, setKind] = useState<PostInteractionAsAccountKind>('like')
  const {mutate} = usePostInteractionAsAccountMutation()
  const isAvailable =
    ax.features.enabled(ax.features.ActAsOtherAccountEnable) &&
    otherAccounts.length > 0

  const run = (account: SessionAccount) => {
    const actionKind = kind
    const handle = sanitizeHandle(account.handle, '@')
    mutate(
      {account, kind: actionKind, post},
      {
        onSuccess: ({active}) => {
          ax.metric('post:actAsAccount:toggle', {
            kind: actionKind,
            active,
            uri: post.uri,
            authorDid: post.author.did,
            logContext,
            feedDescriptor,
          })
          Toast.show(successMessage(actionKind, active, handle))
        },
        onError: error => {
          if (error instanceof PostNotVisibleToAccountError) {
            Toast.show(l`This post isn’t available to ${handle}`, {
              type: 'error',
            })
          } else if (error instanceof SecondaryAccountSignedOutError) {
            Toast.show(l`${handle} is no longer signed in`, {type: 'error'})
          } else {
            Toast.show(failureMessage(actionKind, handle), {type: 'error'})
            if (!isNetworkError(error)) {
              logger.error('actAsOtherAccount: interaction failed', {
                kind: actionKind,
                safeMessage: error,
              })
            }
          }
        },
      },
    )
  }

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
      default:
        return actionKind satisfies never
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
      default:
        return actionKind satisfies never
    }
  }

  const start = (actionKind: PostInteractionAsAccountKind) => {
    setKind(actionKind)
    ax.metric('post:actAsAccount:open', {
      kind: actionKind,
      uri: post.uri,
      authorDid: post.author.did,
      logContext,
      feedDescriptor,
    })
    control.open()
  }

  const dialogTitle = (): string => {
    switch (kind) {
      case 'like':
        return l`Like as…`
      case 'repost':
        return l`Repost as…`
      case 'bookmark':
        return l`Save as…`
      default:
        return kind satisfies never
    }
  }

  const accountLabel = (account: SessionAccount): string => {
    const handle = sanitizeHandle(account.handle, '@')
    switch (kind) {
      case 'like':
        return l`Like as ${handle}`
      case 'repost':
        return l`Repost as ${handle}`
      case 'bookmark':
        return l`Save as ${handle}`
      default:
        return kind satisfies never
    }
  }

  return {
    start: isAvailable ? start : undefined,
    dialog: isAvailable ? (
      <AccountPickerDialog
        control={control}
        title={dialogTitle()}
        accounts={otherAccounts}
        accountLabel={accountLabel}
        onSelectAccount={run}
      />
    ) : null,
  }
}
