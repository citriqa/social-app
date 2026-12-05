import {View} from 'react-native'
import {useLingui} from '@lingui/react/macro'
import {useQuery, useQueryClient} from '@tanstack/react-query'

import {sanitizeHandle} from '#/lib/strings/handles'
import {
  type PostInteractionAsAccountKind,
  PostNotFoundError,
} from '#/state/queries/post'
import {createViewerQueryKey} from '#/state/queries/util'
import {readInteractionAsAccount} from '#/state/queries/written-interactions'
import {type SessionAccount, useGetAccountClients} from '#/state/session'
import {atoms as a} from '#/alf'
import * as Admonition from '#/components/Admonition'
import {Button, ButtonIcon, ButtonText} from '#/components/Button'
import * as Dialog from '#/components/Dialog'
import {
  Bookmark_Filled_Corner0_Rounded as BookmarkFilledIcon,
  Bookmark_Stroke2_Corner0_Rounded as BookmarkIcon,
} from '#/components/icons/Bookmark'
import {
  Heart2_Filled_Stroke2_Corner0_Rounded as HeartFilledIcon,
  Heart2_Stroke2_Corner0_Rounded as HeartIcon,
} from '#/components/icons/Heart2'
import {Repost_Stroke2_Corner2_Rounded as RepostIcon} from '#/components/icons/Repost'
import {LiveRegion} from '#/components/LiveRegion'
import {Loader} from '#/components/Loader'
import {RetryAdmonition, useRetryableError} from '#/components/RetryAdmonition'
import {Text} from '#/components/Typography'
import {type PostForAccount, readPostForAccount} from './eligibility'
import {useInteractionActionLabel, usePostUnavailableMessage} from './labels'

const KINDS: PostInteractionAsAccountKind[] = ['like', 'repost', 'bookmark']

/**
 * Like, repost or save a post as one other signed-in account, each action
 * labelled by whether that account has it, as it sees the post. The read is
 * handed to the action picked, so its checks use the same view, and the action
 * only does what its label says: it adds or removes, never toggles. Until the
 * post is read, no action is offered.
 */
export function ActionsDialog({
  control,
  account,
  postUri,
  onAction,
}: {
  control: Dialog.DialogControlProps
  /** Unset until an account is chosen. */
  account: SessionAccount | undefined
  postUri: string
  /**
   * Called once the dialog has closed, with what was read as the account and
   * whether the action picked adds or removes the interaction.
   */
  onAction: (
    account: SessionAccount,
    kind: PostInteractionAsAccountKind,
    options: {read: PostForAccount; only: 'add' | 'remove'},
  ) => void
}) {
  return (
    <Dialog.Outer control={control} nativeOptions={{preventExpansion: true}}>
      <Dialog.Handle />
      {account && (
        <ActionsDialogInner
          account={account}
          postUri={postUri}
          onAction={(kind, options) =>
            control.close(() => onAction(account, kind, options))
          }
        />
      )}
    </Dialog.Outer>
  )
}

function ActionsDialogInner({
  account,
  postUri,
  onAction,
}: {
  account: SessionAccount
  postUri: string
  onAction: (
    kind: PostInteractionAsAccountKind,
    options: {read: PostForAccount; only: 'add' | 'remove'},
  ) => void
}) {
  const {t: l} = useLingui()
  const queryClient = useQueryClient()
  const getAccountClients = useGetAccountClients()
  const interactionActionLabel = useInteractionActionLabel()
  const postUnavailableMessage = usePostUnavailableMessage()
  const handle = sanitizeHandle(account.handle, '@')
  const title = l({
    message: `As ${handle}`,
    context:
      'Title of the dialog for liking, reposting or saving a post as another signed-in account',
  })
  /*
   * Read afresh each time the dialog opens, and not kept: the labels must
   * match what the action will find.
   */
  const {
    data: read,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: createViewerQueryKey('actAsOtherAccountRead', {
      uri: postUri,
      viewer: account.did,
    }),
    queryFn: () =>
      readPostForAccount({
        did: account.did,
        uri: postUri,
        queryClient,
        getAccountClients,
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })

  const isActive = (read: PostForAccount, kind: PostInteractionAsAccountKind) =>
    !!read.post.viewer &&
    readInteractionAsAccount({
      accountDid: account.did,
      kind,
      postUri,
      viewer: read.post.viewer,
    }).active

  const actionIcon = (kind: PostInteractionAsAccountKind, active: boolean) => {
    switch (kind) {
      case 'like':
        return active ? HeartFilledIcon : HeartIcon
      case 'repost':
        return RepostIcon
      case 'bookmark':
        return active ? BookmarkFilledIcon : BookmarkIcon
      default:
        return kind satisfies never
    }
  }

  const failure = useRetryableError({
    error,
    isLoading: isFetching,
    retry: () => void refetch(),
  })
  // Reading again would not make the post visible to the account.
  const cannotSee = failure.error instanceof PostNotFoundError
  /*
   * What went wrong reading the post, announced as it appears: the actions
   * are offered only once the read succeeds.
   */
  const notice = read
    ? ''
    : cannotSee
      ? postUnavailableMessage(handle)
      : failure.error
        ? l`Couldn’t load this post as ${handle}.`
        : ''

  return (
    <Dialog.ScrollableInner label={title}>
      <View style={[a.gap_lg]}>
        <Text emoji style={[a.text_2xl, a.font_semi_bold]}>
          {title}
        </Text>
        {/*
         * One of the actions, a notice or the loader shows at a time; the
         * notice's live region stays mounted so that it announces the notice.
         */}
        <View>
          {read && (
            <View style={[a.gap_sm]}>
              {KINDS.map(kind => {
                const active = isActive(read, kind)
                const label = interactionActionLabel(kind, active)
                return (
                  <Button
                    key={kind}
                    testID={`actAsOtherAccount-${kind}`}
                    label={label}
                    onPress={() =>
                      onAction(kind, {read, only: active ? 'remove' : 'add'})
                    }
                    size="large"
                    color="secondary">
                    <ButtonIcon icon={actionIcon(kind, active)} />
                    <ButtonText>{label}</ButtonText>
                  </Button>
                )
              })}
            </View>
          )}
          <LiveRegion message={notice}>
            {read ? null : cannotSee ? (
              <Admonition.Admonition type="warning">
                {notice}
              </Admonition.Admonition>
            ) : failure.error ? (
              <RetryAdmonition
                testID="actAsOtherAccount-retry"
                retryLabel={l({
                  message: `Retry loading the post as ${handle}`,
                  context:
                    'Button to retry reading a post as another signed-in account, to like, repost or save it as that account',
                })}
                onRetry={failure.onRetry}
                isRetrying={failure.isRetrying}>
                <Admonition.Text>{notice}</Admonition.Text>
              </RetryAdmonition>
            ) : null}
          </LiveRegion>
          {!read && !failure.error && (
            <View style={[a.align_center, a.py_lg]}>
              <Loader size="xl" />
            </View>
          )}
        </View>
      </View>
      <Dialog.Close />
    </Dialog.ScrollableInner>
  )
}
