import {type PropsWithChildren} from 'react'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook} from '@testing-library/react-native'

import {useActorAutocompleteFn} from '../actor-autocomplete'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString

const mockSearch = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({call: mockSearch[ALICE]}),
  useGetAccountClients: () => (did: DidString) =>
    Promise.resolve({appviewClient: {call: mockSearch[did]}}),
}))
jest.mock('../../preferences/moderation-opts', () => ({
  useModerationOpts: () => undefined,
}))
// The constants only, not the app shell the preferences queries pull in.
jest.mock('../preferences', () => jest.requireActual('../preferences/const'))

function setup() {
  for (const search of Object.values(mockSearch)) {
    search.mockReset().mockResolvedValue({actors: []})
  }
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return renderHook(
    ({accountDid}: {accountDid?: DidString}) =>
      useActorAutocompleteFn({accountDid}),
    {wrapper, initialProps: {}},
  )
}

describe('useActorAutocompleteFn', () => {
  it('keeps its identity, but searches as the latest account', async () => {
    const {result, rerender} = setup()
    const autocomplete = result.current

    await act(() => autocomplete({query: 'carol'}))
    expect(mockSearch[ALICE]).toHaveBeenCalledTimes(1)

    rerender({accountDid: BOB})
    expect(result.current).toBe(autocomplete)

    await act(() => autocomplete({query: 'carol'}))
    expect(mockSearch[BOB]).toHaveBeenCalledTimes(1)
    // Cached per reader: Bob's search did not reuse Alice's results.
    expect(mockSearch[ALICE]).toHaveBeenCalledTimes(1)
  })
})
