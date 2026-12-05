import {type PropsWithChildren} from 'react'
import {Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {renderHook, waitFor} from '@testing-library/react-native'

import {isQueryPersisted} from '#/state/queries/util'
import {useMyLabelersQuery} from '../moderation'

const ALICE = 'did:plc:alice' as DidString
const BOB = 'did:plc:bob' as DidString
const APP_LABELER = 'did:plc:applabeler'
const ALICE_LABELER = 'did:plc:alicelabeler'
const BOB_LABELER = 'did:plc:boblabeler'

const mockAppviewCall = {
  [ALICE]: jest.fn(),
  [BOB]: jest.fn(),
}

function mockPrefs(labelers: string[]) {
  return {
    data: {moderationPrefs: {labelers: labelers.map(did => ({did}))}},
    isLoading: false,
    isFetching: false,
    error: null,
  }
}

jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: ALICE}}),
  useAppviewClient: () => ({call: mockAppviewCall[ALICE]}),
  usePdsClient: () => ({}),
  useGetAccountClients: () => (did: DidString) =>
    Promise.resolve({appviewClient: {call: mockAppviewCall[did]}}),
}))
jest.mock('#/state/queries/preferences', () => ({
  preferencesQueryKey: ['getPreferences'],
  usePreferencesQuery: ({accountDid}: {accountDid?: DidString} = {}) =>
    mockPrefs([accountDid === BOB ? BOB_LABELER : ALICE_LABELER]),
}))

function setup(accountDid?: DidString) {
  Client.appLabelers = [APP_LABELER] as typeof Client.appLabelers
  for (const call of Object.values(mockAppviewCall)) {
    call
      .mockReset()
      .mockImplementation((_method, {dids}: {dids: string[]}) =>
        Promise.resolve({views: dids.map(did => ({creator: {did}}))}),
      )
  }
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  const wrapper = ({children}: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const {result} = renderHook(() => useMyLabelersQuery({accountDid}), {
    wrapper,
  })
  return {result, queryClient}
}

describe('useMyLabelersQuery', () => {
  it('reads another account’s labelers through its own session, unpersisted', async () => {
    const {result, queryClient} = setup(BOB)

    await waitFor(() => expect(result.current.data).toHaveLength(2))
    expect(mockAppviewCall[BOB]).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({dids: [APP_LABELER, BOB_LABELER]}),
    )
    expect(mockAppviewCall[ALICE]).not.toHaveBeenCalled()
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey)
    expect(keys).toEqual([
      [
        'account-labelers-detailed-info',
        {dids: [APP_LABELER, BOB_LABELER], viewer: BOB},
        {},
      ],
    ])
    expect(keys.some(isQueryPersisted)).toBe(false)
  })

  it.each([
    ['unnamed', undefined],
    ['named', ALICE],
  ])(
    'reads the current account’s labelers as it, persisted, when %s',
    async (_, accountDid) => {
      const {result, queryClient} = setup(accountDid)

      await waitFor(() => expect(result.current.data).toHaveLength(2))
      expect(mockAppviewCall[ALICE]).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({dids: [APP_LABELER, ALICE_LABELER]}),
      )
      expect(mockAppviewCall[BOB]).not.toHaveBeenCalled()
      const keys = queryClient
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey)
      expect(keys.every(isQueryPersisted)).toBe(true)
    },
  )
})
