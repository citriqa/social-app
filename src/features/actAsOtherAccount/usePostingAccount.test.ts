import {createElement} from 'react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, renderHook} from '@testing-library/react-native'

import {type SessionAccount} from '#/state/session'
import {usePostingAccount} from './usePostingAccount'

const alice = {
  did: 'did:plc:alice',
  handle: 'alice.test',
  service: 'https://bsky.social/',
  emailConfirmed: true,
} as SessionAccount
const bob = {
  did: 'did:plc:bob',
  handle: 'bob.test',
  service: 'https://bsky.social/',
  pdsUrl: 'https://pds.example/',
  emailConfirmed: true,
} as SessionAccount
const carol = {
  did: 'did:plc:carol',
  handle: 'carol.test',
  service: 'https://bsky.social/',
  emailConfirmed: false,
} as SessionAccount

let mockOtherAccounts: SessionAccount[] = [bob, carol]
let mockCheckEmailConfirmed = true
const mockGetProfile = jest.fn((_method: unknown, _params: {actor: string}) =>
  Promise.resolve({createdAt: '2025-01-01T00:00:00.000Z'}),
)
const mockGetAccountClients = jest.fn((did: string) =>
  Promise.resolve({
    did,
    appviewClient: {call: mockGetProfile},
    pdsClient: `pds:${did}`,
    chatClient: `chat:${did}`,
  }),
)

/*
 * The real session module loads native dependencies, so the hook's session
 * surface is stubbed wholesale, including a stand-in for the error class.
 */
jest.mock('#/state/session', () => {
  class SecondaryAccountSignedOutError extends Error {
    name = 'SecondaryAccountSignedOutError'
  }
  return {
    SecondaryAccountSignedOutError,
    useSession: () => ({currentAccount: alice}),
    useOtherSignedInAccounts: () => mockOtherAccounts,
    useGetAccountClients: () => mockGetAccountClients,
  }
})
jest.mock('#/state/service-config', () => ({
  useCheckEmailConfirmed: () => mockCheckEmailConfirmed,
}))
jest.mock('#/state/queries/profile', () => ({
  RQKEY: (did: string) => ['profile', did],
}))

function renderPostingAccount() {
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  })
  return renderHook(() => usePostingAccount(), {
    wrapper: ({children}) =>
      createElement(QueryClientProvider, {client: queryClient}, children),
  })
}

beforeEach(() => {
  mockOtherAccounts = [bob, carol]
  mockCheckEmailConfirmed = true
  mockGetAccountClients.mockClear()
  mockGetProfile.mockClear()
})

describe('usePostingAccount', () => {
  it('publishes as the current account by default', async () => {
    const {result} = renderPostingAccount()

    expect(result.current.did).toBe(alice.did)
    await expect(result.current.getClients()).resolves.toMatchObject({
      pdsClient: `pds:${alice.did}`,
      dispatchUrl: alice.service,
    })
  })

  it('offers no choice without another signed-in account', () => {
    mockOtherAccounts = []
    const {result} = renderPostingAccount()

    expect(result.current.canChoose).toBe(false)
  })

  it('lists the current account first, then the others', () => {
    const {result} = renderPostingAccount()

    expect(result.current.canChoose).toBe(true)
    expect(result.current.selectableAccounts).toEqual([alice, bob, carol])
  })

  it('resolves the selected account and its upload audience', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(bob)).resolves.toBe('selected')
    })

    expect(result.current.did).toBe(bob.did)
    await expect(result.current.getClients()).resolves.toMatchObject({
      pdsClient: `pds:${bob.did}`,
      dispatchUrl: 'https://pds.example/',
    })
    // A confirmed email exempts the account without fetching its profile.
    expect(mockGetProfile).not.toHaveBeenCalled()
  })

  it('refuses an account that still has to verify its email', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).resolves.toBe(
        'needs-email-verification',
      )
    })

    expect(result.current.did).toBe(alice.did)
    expect(mockGetProfile).toHaveBeenCalledWith(expect.anything(), {
      actor: carol.did,
    })
    // Read as the account being checked.
    expect(mockGetAccountClients).toHaveBeenCalledWith(carol.did)
  })

  it('accepts an unverified account created before the requirement', async () => {
    mockGetProfile.mockResolvedValueOnce({
      createdAt: '2024-01-01T00:00:00.000Z',
    })
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).resolves.toBe('selected')
    })

    expect(result.current.did).toBe(carol.did)
  })

  it('selects nothing when the check cannot be made', async () => {
    mockGetProfile.mockRejectedValueOnce(new Error('offline'))
    const {result} = renderPostingAccount()

    await act(async () => {
      await expect(result.current.select(carol)).rejects.toThrow('offline')
    })

    expect(result.current.did).toBe(alice.did)
  })

  it('goes back to the current account on reset', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })
    act(() => result.current.reset())

    expect(result.current.did).toBe(alice.did)
  })

  it('resolves an explicitly named account regardless of the selection', async () => {
    const {result} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })

    await expect(result.current.getClients(alice.did)).resolves.toMatchObject({
      pdsClient: `pds:${alice.did}`,
      dispatchUrl: alice.service,
    })
  })

  it('fails rather than falling back when the selected account signs out', async () => {
    const {result, rerender} = renderPostingAccount()

    await act(async () => {
      await result.current.select(bob)
    })
    mockOtherAccounts = [carol]
    rerender({})

    expect(result.current.did).toBe(bob.did)
    await expect(result.current.getClients()).rejects.toMatchObject({
      name: 'SecondaryAccountSignedOutError',
    })
    expect(mockGetAccountClients).not.toHaveBeenCalled()
  })
})
