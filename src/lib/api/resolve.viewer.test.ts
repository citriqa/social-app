import {expect, jest, test} from '@jest/globals'

import {resolvesSameForEveryAccount} from '#/lib/api/resolve'

// Keep native media modules out of this pure URL check.
jest.mock('#/logger/sentry/lib', () => ({
  Sentry: {startInactiveSpan: jest.fn(), withActiveSpan: jest.fn()},
}))
jest.mock('#/lib/media/manip', () => ({downloadAndResize: jest.fn()}))
jest.mock('#/state/gallery', () => ({createComposerImage: jest.fn()}))

test.each([
  'https://example.com/article',
  'https://example.com/profile/alice/post/3kabc',
])('%s resolves the same for every account', url => {
  expect(resolvesSameForEveryAccount(url)).toBe(true)
})

test.each([
  'https://bsky.app/profile/alice.test/post/3kabc',
  'https://bsky.app/profile/alice.test/feed/cats',
  'https://bsky.app/profile/alice.test/lists/3kabc',
  'https://bsky.app/starter-pack/alice.test/3kabc',
  'https://bsky.app/start/alice.test/3kabc',
  'https://bsky.app/chat/abc1234',
  'https://go.bsky.app/abc123',
])('%s resolves per account', url => {
  expect(resolvesSameForEveryAccount(url)).toBe(false)
})
