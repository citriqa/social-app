import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {type ModerationOpts} from '@bsky/sdk/moderation'
import {
  QueryClient,
  QueryClientProvider,
  useIsFetching,
} from '@tanstack/react-query'
import {act, render, waitFor} from '@testing-library/react-native'

import {Provider as LabelDefsProvider} from '#/state/preferences/label-defs'
import {
  Provider as ModerationOptsProvider,
  useModerationOpts,
} from '#/state/preferences/moderation-opts'

/*
 * Rendered as the app renders them, through the React Compiler transform:
 * refetching preferences and labelers that come back unchanged must not give
 * new moderation settings, which every moderated view in the app depends on.
 */

const LABELER = 'did:plc:labeler' as DidString

/** As over a network: a refetch is in flight for a while. */
function mockResponse<T>(value: T): Promise<T> {
  return new Promise(resolve => setTimeout(() => resolve(value), 20))
}

const mockPdsCall = jest.fn(() =>
  mockResponse({
    moderationPrefs: {
      adultContentEnabled: false,
      labels: {},
      labelers: [{did: LABELER, labels: {}}],
      mutedWords: [],
      hiddenPosts: [],
    },
    savedFeeds: [],
    feedViewPrefs: {},
    threadViewPrefs: {},
  }),
)
const mockAppviewCall = jest.fn((_method: unknown, {dids}: {dids: string[]}) =>
  mockResponse({
    views: dids.map(did => ({
      creator: {did},
      policies: {labelValues: [], labelValueDefinitions: []},
    })),
  }),
)
const mockLabelerClient = {labelers: new Set(), setLabelers() {}}
const mockHiddenPosts: string[] = []

jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: 'did:plc:alice'}}),
  usePdsClient: () => ({did: 'did:plc:alice', call: mockPdsCall}),
  useAppviewClient: () => ({...mockLabelerClient, call: mockAppviewCall}),
  useChatClient: () => mockLabelerClient,
  useGetAccountClients: () => () => Promise.reject(new Error('unused')),
}))
jest.mock('#/state/session/moderation', () => ({
  applyLabelersToClient: () => false,
  saveLabelers: () => {},
}))
jest.mock('#/state/preferences', () => ({
  ...jest.requireActual('#/state/preferences/label-defs'),
  useHiddenPosts: () => mockHiddenPosts,
}))
jest.mock('#/ageAssurance', () => ({useAgeAssurance: () => ({})}))
jest.mock('#/ageAssurance/util', () => ({
  applyAgeAssuranceToModerationPrefs: (prefs: unknown) => prefs,
}))
jest.mock('#/ageAssurance/state', () => ({
  ageAssuranceForAccountQueryOptions: () => ({queryKey: ['unused']}),
}))
jest.mock('#/analytics', () => ({useAnalytics: () => ({})}))

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const seen: ModerationOpts[] = []
  const refetching = {seen: false}
  function Probe() {
    // Rendered while a refetch is in flight, as the providers above are.
    const isFetching = useIsFetching() > 0
    const opts = useModerationOpts()
    if (isFetching && seen.length > 1) {
      refetching.seen = true
    }
    if (opts && seen.at(-1) !== opts) {
      seen.push(opts)
    }
    return null
  }
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <LabelDefsProvider>
        <ModerationOptsProvider>{children}</ModerationOptsProvider>
      </LabelDefsProvider>
    </QueryClientProvider>
  )
  render(<Probe />, {wrapper})
  return {queryClient, seen, refetching}
}

it('keeps the moderation settings when a refetch changes nothing', async () => {
  const {queryClient, seen, refetching} = setup()
  await waitFor(() => expect(seen.at(-1)?.labelDefs?.[LABELER]).toBeDefined())
  const settled = seen.at(-1)

  await act(() => queryClient.refetchQueries())
  await act(() => queryClient.refetchQueries())

  expect(refetching.seen).toBe(true)
  expect(seen.at(-1)).toBe(settled)
})
