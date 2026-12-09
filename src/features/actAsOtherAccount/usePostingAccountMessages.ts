import {useLingui} from '@lingui/react/macro'

import {type AccountStatusBlock} from '#/state/session/account-status'
import {type AgeAssuranceBlock} from '#/ageAssurance/types'
import {type InteractionBlock} from './postingAccount'

/**
 * Why the posting account can't post, for the toast shown when it is picked
 * and the banner shown when publishing fails, so both give the same guidance.
 * Each names the account by its handle, already sanitized.
 */
export function usePostingAccountMessages() {
  const {t: l} = useLingui()

  const accountStatusBlockMessage = (
    block: AccountStatusBlock,
    handle: string,
  ): string => {
    switch (block) {
      case 'takendown':
        return l`${handle} has been suspended and can’t post. Switch to ${handle} for details.`
      case 'deactivated':
        return l`${handle} is deactivated and can’t post. Switch to ${handle} to reactivate it.`
      case 'signup-queued':
        return l`${handle} is still waiting to be activated and can’t post. Switch to ${handle} to check its status.`
      default:
        return block satisfies never
    }
  }

  const interactionBlockMessage = (
    block: InteractionBlock,
    handle: string,
  ): string => {
    switch (block) {
      case 'reply-not-visible':
        return l`${handle} can’t see the post you’re replying to.`
      case 'reply-not-allowed':
        return l`${handle} can’t reply to this post.`
      case 'quote-not-visible':
        return l`${handle} can’t see the post you’re quoting.`
      case 'quote-not-allowed':
        return l`${handle} can’t quote this post.`
      case 'reply-hidden-by-moderation':
        return l`${handle}’s moderation settings hide the post you’re replying to.`
      case 'quote-hidden-by-moderation':
        return l`${handle}’s moderation settings hide the post you’re quoting.`
      default:
        return block satisfies never
    }
  }

  const ageAssuranceBlockMessage = (
    block: AgeAssuranceBlock,
    handle: string,
  ): string => {
    switch (block) {
      case 'no-access':
        return l`${handle} can’t post until it completes age assurance. Switch to ${handle} to continue.`
      case 'account-data':
        return l`Couldn’t check age assurance for ${handle}. Switch to ${handle} to continue.`
      default:
        return block satisfies never
    }
  }

  return {
    accountStatusBlockMessage,
    interactionBlockMessage,
    ageAssuranceBlockMessage,
  }
}
