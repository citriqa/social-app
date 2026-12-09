import {Text} from 'react-native'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, render, screen, waitFor} from '@testing-library/react-native'

import {createJoinLinkPreviewQueryKey} from '#/state/queries/join-links'
import {isQueryPersisted} from '#/state/queries/util'
import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import {useChatInvite} from './Context'
import {Root} from './Root'

/*
 * In the composer posting as another account, a chat invite preview is that
 * account's view. It must be read through that account's chat client and
 * kept out of the current account's (persisted) previews.
 */

const ALICE = 'did:plc:alice'
const BOB = 'did:plc:bob'
const CODE = 'invite'

const mockAliceCall = jest.fn()
const mockBobCall = jest.fn()
const mockGetAccountClients = jest.fn()
jest.mock('#/state/session', () => ({
  useSession: () => ({
    hasSession: true,
    currentAccount: {did: 'did:plc:alice'},
  }),
  useChatClient: () => ({call: mockAliceCall}),
  useGetAccountClients: () => mockGetAccountClients,
}))
jest.mock('#/logger', () => ({logger: {error: () => {}}}))
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({})}))
jest.mock('#/components/intents/IntentDialogs', () => ({
  useIntentDialogs: () => ({}),
}))
jest.mock('#/components/Button', () => ({}))
jest.mock('#/components/icons/common', () => ({}))
jest.mock('#/components/icons/Arrow', () => ({}))
jest.mock('#/components/icons/ArrowBoxRight', () => ({}))
jest.mock('#/components/icons/ChainLink', () => ({}))
jest.mock('#/components/icons/Check', () => ({}))
jest.mock('#/components/icons/RaisingHand', () => ({}))
jest.mock('#/components/Toast', () => ({show: () => {}}))
jest.mock('expo-clipboard', () => ({setStringAsync: () => {}}))

function preview(viewer: string) {
  return {
    $type: 'chat.bsky.group.defs#disabledJoinLinkPreviewView' as const,
    code: CODE,
    /*
     * Not part of the view; marks whose read it was, so the test can tell
     * which account's data is shown.
     */
    readAs: viewer,
  }
}

function Status() {
  const {status, preview: shown} = useChatInvite()
  return (
    <Text>
      {status}:{(shown as {readAs?: string} | undefined)?.readAs ?? 'none'}
    </Text>
  )
}

function setup(viewer?: typeof BOB) {
  i18n.loadAndActivate({locale: 'en', messages: {}})
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const root = (
    <Root code={CODE} initialPreview={preview(viewer ?? ALICE)} hasFixedHeight>
      <Status />
    </Root>
  )
  render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        {viewer ? (
          <ViewerAccountProvider accountDid={viewer} handle="viewer.test">
            {root}
          </ViewerAccountProvider>
        ) : (
          root
        )}
      </I18nProvider>
    </QueryClientProvider>,
  )
  return queryClient
}

const aliceKey = createJoinLinkPreviewQueryKey({
  codes: [CODE],
  hasSession: true,
})

beforeEach(() => {
  mockAliceCall
    .mockReset()
    .mockResolvedValue({joinLinkPreviews: [preview(ALICE)]})
  mockBobCall.mockReset().mockResolvedValue({joinLinkPreviews: [preview(BOB)]})
  mockGetAccountClients
    .mockReset()
    .mockImplementation((did: string) =>
      Promise.resolve(
        did === BOB ? {did, chatClient: {call: mockBobCall}} : undefined,
      ),
    )
})

describe('ChatInvite.Root', () => {
  it('keeps the current account’s preview in its persisted cache', () => {
    const queryClient = setup()
    expect(queryClient.getQueryData(aliceKey)).toEqual({
      joinLinkPreviews: [preview(ALICE)],
    })
  })

  it('keeps another account’s preview out of the current account’s cache', async () => {
    const queryClient = setup(BOB)
    expect(screen.getByText(`unavailable:${BOB}`)).toBeTruthy()
    expect(queryClient.getQueryData(aliceKey)).toBeUndefined()
    for (const query of queryClient.getQueryCache().getAll()) {
      expect(isQueryPersisted(query.queryKey)).toBe(false)
    }

    // Refreshing it reads as that account, never through the current one.
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(mockBobCall).toHaveBeenCalled())
    expect(mockGetAccountClients).toHaveBeenCalledWith(BOB)
    expect(mockAliceCall).not.toHaveBeenCalled()
    expect(screen.getByText(`unavailable:${BOB}`)).toBeTruthy()
  })
})
