import {useImperativeHandle, useRef, useState} from 'react'
import {useLingui} from '@lingui/react/macro'
import {useQueryClient} from '@tanstack/react-query'

import {announceForVoiceOver} from '#/lib/announce'
import {useHaptics} from '#/lib/haptics'
import {isNetworkError} from '#/lib/strings/errors'
import {sanitizeHandle} from '#/lib/strings/handles'
import {logger} from '#/logger'
import {
  type PostAsAccountBlock,
  PostInteractionAsAccountBlockedError,
  type PostInteractionAsAccountKind,
  PostNotFoundError,
  usePostInteractionAsAccountMutation,
} from '#/state/queries/post'
import {
  getOtherSignedInAccounts,
  SecondaryAccountSignedOutError,
  type SessionAccount,
  useGetAccountClients,
  useGetCurrentAccountDid,
  useSession,
} from '#/state/session'
import {type AccountStatusBlock} from '#/state/session/account-status'
import * as Dialog from '#/components/Dialog'
import {AccountPickerDialog} from '#/components/dialogs/SwitchAccount'
import * as Toast from '#/components/Toast'
import {type AgeAssuranceBlock} from '#/ageAssurance/types'
import {type Metrics, useAnalytics} from '#/analytics'
import {type app} from '#/lexicons'
import {ActionsDialog} from './ActionsDialog'
import {
  getAccountActBlock,
  getInteractionBlock,
  type PostForAccount,
  readPostForAccount,
} from './eligibility'
import {useInteractionActionLabel, usePostUnavailableMessage} from './labels'

type Post = Pick<app.bsky.feed.defs.PostView, 'uri' | 'cid' | 'author'>
type LogContext = Metrics['post:actAsAccount:open']['logContext']

/**
 * Like, repost or save a post as another signed-in account, from the long
 * press of the like, repost and bookmark buttons (`start`), or from the
 * post's menu (`openActions`). `start` acts as the only other signed-in
 * account, or opens a picker when there are several, and only ever adds the
 * interaction; its toast offers to undo that, or to remove the interaction
 * the account already had. `openActions` lists the actions for the account
 * chosen, or for the only other account, as that account has them, and can
 * undo them too. They, and `pickLabel`, are `undefined` when there is no
 * other signed-in account, so callers can leave them unbound.
 *
 * An account that is taken down, deactivated or still in the signup queue, or
 * that age assurance keeps from using the app while it is current, is refused
 * with an explanation, as is adding an interaction to a post it can't see,
 * whose author is blocked either way, or that its own moderation hides for
 * good (see `getPostActBlock`). Undoing an interaction is never refused.
 *
 * Where the feature is off, it reads no accounts, holds no dialog controls,
 * state or mutation and renders nothing, so every post's controls can call it:
 * what acts is mounted with the `dialog`, only while another account is
 * available.
 *
 * Its metrics leave out the post, its author and the feed: they are recorded
 * as the current account, and joined with the other account's public like or
 * repost, they would link the two accounts.
 */
export function useActAsOtherAccount({
  post,
  logContext,
}: {
  post: Post
  logContext: LogContext
}) {
  const {t: l} = useLingui()
  const ax = useAnalytics()
  const isEnabled = ax.features.enabled(ax.features.ActAsOtherAccountEnable)
  // oxlint-disable-next-line bsky-internal/require-named-account -- only to list the other signed-in accounts
  const {accounts, currentAccount} = useSession()
  /*
   * As `useOtherSignedInAccounts`, which reads every account's tokens, but
   * only once the feature is on.
   */
  const otherAccounts = isEnabled
    ? getOtherSignedInAccounts(accounts, currentAccount?.did)
    : []
  const onlyAccount = otherAccounts.length === 1 ? otherAccounts[0] : undefined
  const actorRef = useRef<Actor>(null)

  if (otherAccounts.length === 0) {
    return {
      start: undefined,
      openActions: undefined,
      pickLabel: undefined,
      dialog: null,
    }
  }

  const accountLabel = (
    account: SessionAccount,
    actionKind: PostInteractionAsAccountKind | 'any',
  ): string => {
    const handle = sanitizeHandle(account.handle, '@')
    switch (actionKind) {
      case 'like':
        return l`Like as ${handle}`
      case 'repost':
        return l`Repost as ${handle}`
      case 'bookmark':
        return l`Save as ${handle}`
      case 'any':
        return l({
          message: `As ${handle}…`,
          context:
            'Post menu item to like, repost or save the post as the signed-in account named',
        })
      default:
        return actionKind satisfies never
    }
  }

  /**
   * The label of what acts as another account, naming it when it is the only
   * one: the long press's accessibility action, the picker's title, and the
   * post menu's item.
   */
  const pickLabel = (actionKind: PostInteractionAsAccountKind | 'any') => {
    if (onlyAccount) {
      return accountLabel(onlyAccount, actionKind)
    }
    switch (actionKind) {
      case 'like':
        return l`Like as…`
      case 'repost':
        return l`Repost as…`
      case 'bookmark':
        return l`Save as…`
      case 'any':
        return l({
          message: `As another account…`,
          context:
            'Post menu item to like, repost or save the post as another signed-in account',
        })
      default:
        return actionKind satisfies never
    }
  }

  return {
    start: (actionKind: PostInteractionAsAccountKind) =>
      actorRef.current?.start(actionKind),
    openActions: () => actorRef.current?.openActions(),
    /** See `pickLabel`. */
    pickLabel,
    dialog: (
      <ActAsOtherAccount
        ref={actorRef}
        post={post}
        logContext={logContext}
        otherAccounts={otherAccounts}
        pickLabel={pickLabel}
        accountLabel={accountLabel}
      />
    ),
  }
}

type Actor = {
  start: (actionKind: PostInteractionAsAccountKind) => void
  openActions: () => void
}

/**
 * The dialogs and the mutation that act as another account, mounted only where
 * that is offered so that other posts' controls don't each hold them.
 */
function ActAsOtherAccount({
  ref,
  post,
  logContext,
  otherAccounts,
  pickLabel,
  accountLabel,
}: {
  ref: React.Ref<Actor>
  post: Post
  logContext: LogContext
  /** At least one. */
  otherAccounts: SessionAccount[]
  pickLabel: (actionKind: PostInteractionAsAccountKind | 'any') => string
  accountLabel: (
    account: SessionAccount,
    actionKind: PostInteractionAsAccountKind | 'any',
  ) => string
}) {
  const ax = useAnalytics()
  const haptics = useHaptics()
  const run = useRunAsOtherAccount({post, logContext})
  const pickerControl = Dialog.useDialogControl()
  const actionsControl = Dialog.useDialogControl()
  /** The action picked by long press, or `'any'` from the post's menu. */
  const [pickFor, setPickFor] = useState<PostInteractionAsAccountKind | 'any'>(
    'like',
  )
  const [actionsAccount, setActionsAccount] = useState<SessionAccount>()
  const onlyAccount = otherAccounts.length === 1 ? otherAccounts[0] : undefined

  const openActionsFor = (account: SessionAccount) => {
    setActionsAccount(account)
    actionsControl.open()
  }

  useImperativeHandle(ref, () => ({
    start: actionKind => {
      ax.metric('post:actAsAccount:open', {kind: actionKind, logContext})
      if (onlyAccount) {
        void run(onlyAccount, actionKind, {only: 'add'})
      } else {
        setPickFor(actionKind)
        pickerControl.open()
      }
    },
    openActions: () => {
      if (onlyAccount) {
        openActionsFor(onlyAccount)
      } else {
        setPickFor('any')
        pickerControl.open()
      }
    },
  }))

  return (
    <>
      <AccountPickerDialog
        control={pickerControl}
        title={pickLabel(pickFor)}
        accounts={otherAccounts}
        accountLabel={account => accountLabel(account, pickFor)}
        onSelectAccount={account => {
          if (pickFor === 'any') {
            openActionsFor(account)
          } else {
            /*
             * Picking the account commits the action; acting at once, the
             * long press's own haptic stands for it.
             */
            haptics.confirm()
            // A long press only adds; its toast and the menu remove.
            void run(account, pickFor, {only: 'add'})
          }
        }}
      />
      <ActionsDialog
        control={actionsControl}
        account={actionsAccount}
        postUri={post.uri}
        onAction={(account, actionKind, options) => {
          haptics.confirm()
          ax.metric('post:actAsAccount:open', {kind: actionKind, logContext})
          void run(account, actionKind, options)
        }}
      />
    </>
  )
}

/**
 * Acting as the account picked. Each action handles its own result via
 * `mutateAsync`. Callbacks passed to `mutate` only fire for the observer's
 * latest call, so overlapping actions (e.g. like as one account, then quickly
 * repost as another) would drop the earlier action's toast, metric or error
 * logging.
 */
function useRunAsOtherAccount({
  post,
  logContext,
}: {
  post: Post
  logContext: LogContext
}) {
  const {t: l} = useLingui()
  const ax = useAnalytics()
  const queryClient = useQueryClient()
  const getAccountClients = useGetAccountClients()
  const {mutateAsync} = usePostInteractionAsAccountMutation()
  const getCurrentAccountDid = useGetCurrentAccountDid()

  const postUnavailableMessage = usePostUnavailableMessage()
  const interactionActionLabel = useInteractionActionLabel()

  /**
   * Shows the outcome of an action. For an account other than the current one
   * the toast is all there is to show what happened, so VoiceOver, which
   * doesn't read toasts, is told as well.
   */
  const notify = (
    message: string,
    {
      type,
      action,
    }: {
      type?: Toast.ToastType
      /**
       * A button, like the bookmark button's “Undo” toast has. It does nothing
       * once the account the toast was shown for is no longer current: the
       * toast outlives the current account's screens, and what the button
       * acts as was picked from them.
       */
      action?: {label: string; onPress: () => void}
    } = {},
  ) => {
    const shownFor = getCurrentAccountDid()
    const onPressAction = () => {
      if (getCurrentAccountDid() === shownFor) {
        action?.onPress()
      }
    }
    Toast.show(
      action ? (
        <Toast.Outer>
          <Toast.Icon />
          <Toast.Text>{message}</Toast.Text>
          <Toast.Action label={action.label} onPress={onPressAction}>
            {action.label}
          </Toast.Action>
        </Toast.Outer>
      ) : (
        message
      ),
      {type},
    )
    announceForVoiceOver(message)
  }

  const run = async (
    account: SessionAccount,
    actionKind: PostInteractionAsAccountKind,
    {
      read,
      only,
    }: {
      /** The post as the account sees it, if it was read already. */
      read?: PostForAccount
      /**
       * Whether this adds or removes the interaction, leaving it be if the
       * account already has it, or doesn't: an action never does the
       * opposite of what was asked. See `usePostInteractionAsAccountMutation`.
       */
      only: 'add' | 'remove'
    },
  ) => {
    const handle = sanitizeHandle(account.handle, '@')
    try {
      /*
       * Removing is never refused, so an account that may no longer act can
       * still undo what it did.
       */
      const accountBlock =
        only === 'add'
          ? await getAccountActBlock({account, queryClient, getAccountClients})
          : undefined
      if (accountBlock) {
        if ('accountStatusBlock' in accountBlock) {
          notify(statusBlockMessage(accountBlock.accountStatusBlock, handle), {
            type: 'warning',
          })
        } else {
          showAgeAssuranceBlockToast(accountBlock.ageAssuranceBlock, handle)
        }
        return
      }
      const postRead =
        read ??
        (await readPostForAccount({
          did: account.did,
          uri: post.uri,
          queryClient,
          getAccountClients,
        }))
      const {active, changed} = await mutateAsync({
        account,
        kind: actionKind,
        post,
        accountPost: postRead.post,
        addBlock: getInteractionBlock(postRead, actionKind),
        only,
      })
      const remove = () => void run(account, actionKind, {only: 'remove'})
      if (!changed) {
        if (active) {
          notify(alreadyMessage(actionKind, handle), {
            type: 'warning',
            action: {
              label: interactionActionLabel(actionKind, true),
              onPress: remove,
            },
          })
        } else {
          notify(notActiveMessage(actionKind, handle))
        }
        return
      }
      ax.metric('post:actAsAccount:toggle', {
        kind: actionKind,
        active,
        logContext,
      })
      if (active) {
        notify(addedMessage(actionKind, handle), {
          type: 'success',
          action: {
            label: l({
              message: `Undo`,
              context:
                'Toast button to undo liking, reposting or saving a post as another signed-in account',
            }),
            onPress: remove,
          },
        })
      } else {
        notify(removedMessage(actionKind, handle))
      }
    } catch (error) {
      if (error instanceof PostInteractionAsAccountBlockedError) {
        notify(postBlockMessage(error.block, handle), {type: 'warning'})
      } else if (error instanceof PostNotFoundError) {
        notify(postBlockMessage('not-visible', handle), {type: 'warning'})
      } else if (error instanceof SecondaryAccountSignedOutError) {
        notify(l`${handle} is no longer signed in`, {type: 'error'})
      } else {
        notify(failureMessage(actionKind, handle), {type: 'error'})
        if (!isNetworkError(error)) {
          logger.error('actAsOtherAccount: interaction failed', {
            kind: actionKind,
            safeMessage: error,
          })
        }
      }
    }
  }

  return run

  function addedMessage(
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ): string {
    switch (actionKind) {
      case 'like':
        return l({
          message: `Liked as ${handle}`,
          context: 'Toast after liking a post as another signed-in account',
        })
      case 'repost':
        return l({
          message: `Reposted as ${handle}`,
          context: 'Toast after reposting as another signed-in account',
        })
      case 'bookmark':
        return l({
          message: `Added to saved posts as ${handle}`,
          context: 'Toast after saving a post as another signed-in account',
        })
      default:
        return actionKind satisfies never
    }
  }

  function alreadyMessage(
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ): string {
    switch (actionKind) {
      case 'like':
        return l({
          message: `${handle} already liked this`,
          context:
            'Toast when long-pressing like to like as another signed-in account that already liked the post',
        })
      case 'repost':
        return l({
          message: `${handle} already reposted this`,
          context:
            'Toast when long-pressing repost to repost as another signed-in account that already reposted the post',
        })
      case 'bookmark':
        return l({
          message: `${handle} already saved this`,
          context:
            'Toast when long-pressing save to save as another signed-in account that already saved the post',
        })
      default:
        return actionKind satisfies never
    }
  }

  function notActiveMessage(
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ): string {
    switch (actionKind) {
      case 'like':
        return l({
          message: `${handle} hasn’t liked this`,
          context:
            'Toast when undoing a like as another signed-in account that no longer likes the post',
        })
      case 'repost':
        return l({
          message: `${handle} hasn’t reposted this`,
          context:
            'Toast when undoing a repost as another signed-in account that no longer has it reposted',
        })
      case 'bookmark':
        return l({
          message: `${handle} hasn’t saved this`,
          context:
            'Toast when undoing a save as another signed-in account that no longer has the post saved',
        })
      default:
        return actionKind satisfies never
    }
  }

  function removedMessage(
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ): string {
    switch (actionKind) {
      case 'like':
        return l({
          message: `Like removed as ${handle}`,
          context: 'Toast after undoing a like as another signed-in account',
        })
      case 'repost':
        return l({
          message: `Repost removed as ${handle}`,
          context: 'Toast after undoing a repost as another signed-in account',
        })
      case 'bookmark':
        return l({
          message: `Removed from saved posts as ${handle}`,
          context:
            'Toast after removing a post from saved posts as another signed-in account',
        })
      default:
        return actionKind satisfies never
    }
  }

  function postBlockMessage(block: PostAsAccountBlock, handle: string): string {
    switch (block) {
      case 'blocked':
        return l`Cannot interact with a blocked user as ${handle}`
      case 'not-visible':
      case 'hidden-by-moderation':
        return postUnavailableMessage(handle)
      default:
        return block satisfies never
    }
  }

  function statusBlockMessage(
    block: AccountStatusBlock,
    handle: string,
  ): string {
    switch (block) {
      case 'takendown':
        return l`${handle} has been suspended and can’t do this. Switch to ${handle} for details.`
      case 'deactivated':
        return l`${handle} is deactivated and can’t do this. Switch to ${handle} to reactivate it.`
      case 'signup-queued':
        return l`${handle} is still waiting to be activated and can’t do this. Switch to ${handle} to check its status.`
      default:
        return block satisfies never
    }
  }

  /**
   * As the composer does: an account kept out is a refusal, an account whose
   * age assurance couldn't be read is a failure.
   */
  function showAgeAssuranceBlockToast(
    block: AgeAssuranceBlock,
    handle: string,
  ) {
    switch (block) {
      case 'no-access':
        notify(
          l`${handle} can’t do this until it completes age assurance. Switch to ${handle} to continue.`,
          {type: 'warning'},
        )
        break
      case 'account-data':
        notify(
          l`Couldn’t check age assurance for ${handle}. Switch to ${handle} to continue.`,
          {type: 'error'},
        )
        break
      default:
        block satisfies never
    }
  }

  function failureMessage(
    actionKind: PostInteractionAsAccountKind,
    handle: string,
  ): string {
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
}
