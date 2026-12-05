import {Pressable as MockPressable, Text as MockText} from 'react-native'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {fireEvent, render, screen, waitFor} from '@testing-library/react-native'

import {PostNotFoundError} from '#/state/queries/post'
import {type SessionAccount} from '#/state/session'
import {type app} from '#/lexicons'
import {ActionsDialog} from './ActionsDialog'

const mockReadPostForAccount = jest.fn()
const mockAnnounce = jest.fn()

jest.mock('#/lib/announce', () => ({
  announceForVoiceOver: (message: string) => mockAnnounce(message),
}))

jest.mock('./eligibility', () => ({
  readPostForAccount: (...args: unknown[]) => mockReadPostForAccount(...args),
}))
jest.mock('#/state/queries/written-interactions', () => ({
  readInteractionAsAccount: ({
    kind,
    viewer,
  }: {
    kind: string
    viewer: app.bsky.feed.defs.ViewerState
  }) => ({
    active: !!(kind === 'bookmark'
      ? viewer.bookmarked
      : viewer[kind as 'like']),
  }),
}))
jest.mock('#/state/session', () => ({
  useGetAccountClients: () => () => Promise.resolve({}),
}))
jest.mock('#/components/Dialog', () => ({
  Outer: ({children}: {children: React.ReactNode}) => children,
  ScrollableInner: ({children}: {children: React.ReactNode}) => children,
  Handle: () => null,
  Close: () => null,
}))
jest.mock('#/components/Button', () => ({
  Button: ({
    label,
    onPress,
    testID,
  }: {
    label: string
    onPress: () => void
    testID: string
  }) => (
    <MockPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint=""
      onPress={onPress}>
      <MockText>{label}</MockText>
    </MockPressable>
  ),
  ButtonIcon: () => null,
  ButtonText: () => null,
}))
jest.mock('#/components/Typography', () => ({
  Text: ({children}: {children: React.ReactNode}) => (
    <MockText>{children}</MockText>
  ),
}))
jest.mock('#/components/Admonition', () => ({
  Text: ({children}: {children: React.ReactNode}) => (
    <MockText>{children}</MockText>
  ),
  Admonition: ({children}: {children: React.ReactNode}) => (
    <MockText>{children}</MockText>
  ),
}))
jest.mock('#/state/queries/post', () => ({
  PostNotFoundError: class extends Error {},
}))
jest.mock('#/components/RetryAdmonition', () => ({
  ...jest.requireActual<typeof import('#/components/RetryAdmonition')>(
    '#/components/RetryAdmonition',
  ),
  RetryAdmonition: ({
    children,
    onRetry,
    isRetrying,
    testID,
  }: {
    children: React.ReactNode
    onRetry: () => void
    isRetrying?: boolean
    testID: string
  }) => (
    <MockPressable
      testID={testID}
      accessibilityState={{busy: !!isRetrying}}
      onPress={onRetry}>
      {children}
    </MockPressable>
  ),
}))
jest.mock('#/components/Loader', () => ({
  Loader: () => {
    const {Text: MockText} =
      jest.requireActual<typeof import('react-native')>('react-native')
    return <MockText>loading</MockText>
  },
}))

i18n.loadAndActivate({locale: 'en', messages: {}})

const alice = {
  service: 'https://pds.test',
  did: 'did:plc:alice',
  handle: 'alice.test',
} as SessionAccount
const POST_URI = 'at://did:plc:author/app.bsky.feed.post/1'

function renderDialog(onAction = jest.fn()) {
  const close = jest.fn((callback?: () => void) => callback?.())
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider i18n={i18n}>
        <ActionsDialog
          control={{id: 'test', ref: {current: null}, open: jest.fn(), close}}
          account={alice}
          postUri={POST_URI}
          onAction={onAction}
        />
      </I18nProvider>
    </QueryClientProvider>,
  )
  return {onAction}
}

describe('ActionsDialog', () => {
  it('labels each action by what the account has, once read', async () => {
    const read = {
      post: {uri: POST_URI, viewer: {like: 'at://like', bookmarked: true}},
      moderationOpts: {},
    }
    mockReadPostForAccount.mockResolvedValue(read)
    const {onAction} = renderDialog()

    expect(screen.getByText('loading')).toBeTruthy()
    expect(await screen.findByLabelText('Remove like')).toBeTruthy()
    expect(screen.getByLabelText('Repost')).toBeTruthy()
    expect(screen.getByLabelText('Remove from saved posts')).toBeTruthy()

    fireEvent.press(screen.getByLabelText('Remove like'))
    fireEvent.press(screen.getByLabelText('Repost'))

    // Each action only does what its label says.
    expect(onAction).toHaveBeenCalledWith(alice, 'like', {
      read,
      only: 'remove',
    })
    expect(onAction).toHaveBeenCalledWith(alice, 'repost', {read, only: 'add'})
  })

  it('offers a retry instead of actions when the read fails', async () => {
    mockReadPostForAccount.mockRejectedValueOnce(new Error('network'))
    renderDialog()

    const retry = await screen.findByTestId('actAsOtherAccount-retry')
    expect(screen.queryByTestId('actAsOtherAccount-like')).toBeNull()

    mockReadPostForAccount.mockResolvedValue({
      post: {uri: POST_URI, viewer: {}},
      moderationOpts: {},
    })
    fireEvent.press(retry)
    expect(await screen.findByLabelText('Like')).toBeTruthy()
    await waitFor(() =>
      expect(screen.queryByTestId('actAsOtherAccount-retry')).toBeNull(),
    )
  })

  it('keeps Retry, which has focus, while it retries', async () => {
    mockReadPostForAccount.mockRejectedValueOnce(new Error('network'))
    renderDialog()

    const retry = await screen.findByTestId('actAsOtherAccount-retry')
    let fail = (_: Error) => {}
    mockReadPostForAccount.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    fireEvent.press(retry)
    await waitFor(() =>
      expect(
        screen.getByTestId('actAsOtherAccount-retry').props.accessibilityState,
      ).toEqual({busy: true}),
    )
    expect(screen.queryByText('loading')).toBeNull()

    fail(new Error('network'))
    await waitFor(() =>
      expect(
        screen.getByTestId('actAsOtherAccount-retry').props.accessibilityState,
      ).toEqual({busy: false}),
    )
  })

  it('announces why it offers no actions', async () => {
    mockReadPostForAccount.mockRejectedValueOnce(new Error('network'))
    renderDialog()

    await screen.findByTestId('actAsOtherAccount-retry')
    expect(mockAnnounce).toHaveBeenCalledWith(
      expect.stringMatching(/Couldn’t load this post as .*@alice\.test/),
    )
  })

  it('says a post the account can’t see isn’t available, without a retry', async () => {
    mockReadPostForAccount.mockRejectedValueOnce(new PostNotFoundError())
    renderDialog()

    expect(
      await screen.findByText(/This post isn’t available to .*@alice\.test/),
    ).toBeTruthy()
    expect(screen.queryByTestId('actAsOtherAccount-retry')).toBeNull()
    expect(screen.queryByTestId('actAsOtherAccount-like')).toBeNull()
  })
})
