import {
  QuoteNotAllowedError,
  ReplyDeletedError,
  ReplyNotAllowedError,
} from '#/lib/api/index'
import {EmbeddingDisabledError, PostNotFoundError} from '#/lib/api/resolve'
import {SecondaryAccountSignedOutError} from '#/state/session'
import {
  PostingAccountInteractionError,
  PostingAccountStatusError,
} from '#/features/actAsOtherAccount/postingAccount'
import {
  OthersListInReplySettingsError,
  PostingAccountAgeAssuranceError,
  PostingDefaultsUnavailableError,
  shouldLogPostingAccountError,
  shouldLogPublishError,
} from './publish-errors'

jest.mock('#/lib/api/index', () => ({
  ReplyDeletedError: class extends Error {},
  ReplyNotAllowedError: class extends Error {},
  QuoteNotAllowedError: class extends Error {},
}))
jest.mock('#/lib/api/resolve', () => ({
  EmbeddingDisabledError: class extends Error {},
  PostNotFoundError: class extends Error {},
}))
jest.mock('#/state/session', () => ({
  SecondaryAccountSignedOutError: class extends Error {},
}))
jest.mock('#/features/actAsOtherAccount/postingAccount', () => ({
  PostingAccountInteractionError: class extends Error {},
  PostingAccountStatusError: class extends Error {},
}))

const networkError = new TypeError('Network request failed')
const unexpected = new Error('Something broke')

/** The refusals the composer explains to the user. */
const refusals = [
  new ReplyNotAllowedError(),
  new QuoteNotAllowedError(),
  new PostNotFoundError(),
  new PostingAccountInteractionError('reply-not-allowed'),
  new SecondaryAccountSignedOutError('did:plc:bob'),
  new PostingAccountStatusError('takendown'),
  new PostingAccountAgeAssuranceError('no-access'),
  new PostingDefaultsUnavailableError({cause: unexpected}),
  new OthersListInReplySettingsError(),
]

describe('shouldLogPublishError', () => {
  it.each([true, false])(
    'does not log refusals the composer explains (as the current account: %s)',
    isPostingAsCurrentAccount => {
      for (const e of refusals) {
        expect(shouldLogPublishError(e, {isPostingAsCurrentAccount})).toBe(
          false,
        )
      }
    },
  )

  it('logs everything else as the current account, as it always has', () => {
    for (const e of [
      unexpected,
      networkError,
      new ReplyDeletedError(),
      new EmbeddingDisabledError(),
    ]) {
      expect(shouldLogPublishError(e, {isPostingAsCurrentAccount: true})).toBe(
        true,
      )
    }
  })

  it('logs only unexpected errors as another account', () => {
    expect(
      shouldLogPublishError(unexpected, {isPostingAsCurrentAccount: false}),
    ).toBe(true)
    for (const e of [
      networkError,
      new ReplyDeletedError(),
      new EmbeddingDisabledError(),
    ]) {
      expect(shouldLogPublishError(e, {isPostingAsCurrentAccount: false})).toBe(
        false,
      )
    }
  })
})

describe('shouldLogPostingAccountError', () => {
  it('logs only unexpected errors', () => {
    expect(shouldLogPostingAccountError(unexpected)).toBe(true)
    expect(shouldLogPostingAccountError(networkError)).toBe(false)
    expect(
      shouldLogPostingAccountError(
        new SecondaryAccountSignedOutError('did:plc:bob'),
      ),
    ).toBe(false)
    expect(
      shouldLogPostingAccountError(new PostingAccountStatusError('takendown')),
    ).toBe(false)
  })
})
