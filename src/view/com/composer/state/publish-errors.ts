import {
  QuoteNotAllowedError,
  ReplyDeletedError,
  ReplyNotAllowedError,
} from '#/lib/api/index'
import {EmbeddingDisabledError, PostNotFoundError} from '#/lib/api/resolve'
import {isNetworkError} from '#/lib/strings/errors'
import {SecondaryAccountSignedOutError} from '#/state/session'
import {type AgeAssuranceBlock} from '#/ageAssurance/types'
import {
  PostingAccountInteractionError,
  PostingAccountStatusError,
} from '#/features/actAsOtherAccount/postingAccount'

/**
 * The reply settings name a list the posting account does not own. See
 * `withoutOthersLists`.
 */
export class OthersListInReplySettingsError extends Error {
  constructor() {
    super('The reply settings name a list the posting account does not own')
    this.name = 'OthersListInReplySettingsError'
  }
}

/** Age assurance keeps the posting account from using the app. */
export class PostingAccountAgeAssuranceError extends Error {
  constructor(readonly block: AgeAssuranceBlock) {
    super(`Age assurance keeps the posting account out: ${block}`)
    this.name = 'PostingAccountAgeAssuranceError'
  }
}

/** The posting account's default reply and quote settings could not be loaded. */
export class PostingDefaultsUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('Could not load the posting account defaults', options)
    this.name = 'PostingDefaultsUnavailableError'
  }
}

/**
 * Whether the error is the posting account being signed out or unable to act,
 * which the composer explains rather than reports.
 */
function isPostingAccountUnavailable(e: unknown) {
  return (
    e instanceof SecondaryAccountSignedOutError ||
    e instanceof PostingAccountStatusError
  )
}

/**
 * Whether a failure to publish should be logged. Refusals the composer
 * expects and explains are not: the posting account may not reply to, quote
 * or see a post, is signed out or can't act, or its defaults or chosen reply
 * settings stand in the way.
 *
 * As the current account, everything else is logged, as it always was. As
 * another account, network errors and posts that are gone or can't be quoted
 * are not either.
 */
export function shouldLogPublishError(
  e: unknown,
  {isPostingAsCurrentAccount}: {isPostingAsCurrentAccount: boolean},
): boolean {
  if (
    isPostingAccountUnavailable(e) ||
    e instanceof ReplyNotAllowedError ||
    e instanceof QuoteNotAllowedError ||
    e instanceof PostNotFoundError ||
    e instanceof PostingAccountInteractionError ||
    e instanceof PostingAccountAgeAssuranceError ||
    e instanceof PostingDefaultsUnavailableError ||
    e instanceof OthersListInReplySettingsError
  ) {
    return false
  }
  if (isPostingAsCurrentAccount) {
    return true
  }
  return !(
    isNetworkError(e) ||
    e instanceof ReplyDeletedError ||
    e instanceof EmbeddingDisabledError
  )
}

/**
 * Whether a failure to check or reach the posting account should be logged:
 * not when it is signed out or can't act, which the composer explains, nor
 * for network errors.
 */
export function shouldLogPostingAccountError(e: unknown): boolean {
  return !isPostingAccountUnavailable(e) && !isNetworkError(e)
}
