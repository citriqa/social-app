import {useLingui} from '@lingui/react/macro'

import {type PostInteractionAsAccountKind} from '#/state/queries/post'

/**
 * What act-as shows when the account it acts as can't see the post, or may not
 * interact with it as its own moderation hides it.
 */
export function usePostUnavailableMessage() {
  const {t: l} = useLingui()
  return (handle: string): string => l`This post isn’t available to ${handle}`
}

/**
 * The label of the action that adds an interaction, or removes it when the
 * account has it, in the app's wording for each.
 */
export function useInteractionActionLabel() {
  const {t: l} = useLingui()
  return (kind: PostInteractionAsAccountKind, isActive: boolean): string => {
    switch (kind) {
      case 'like':
        return isActive ? l`Remove like` : l`Like`
      case 'repost':
        return isActive
          ? l`Remove repost`
          : l({message: `Repost`, context: 'action'})
      case 'bookmark':
        return isActive ? l`Remove from saved posts` : l`Add to saved posts`
      default:
        return kind satisfies never
    }
  }
}
