import {type SessionData} from '@atproto/lex-password-session'
import {beforeEach, describe, expect, it, jest} from '@jest/globals'
import {act, render} from '@testing-library/react-native'

import {type Schema} from '#/state/persisted/schema'
import {refreshJwtOf, type SessionAccount} from '../types'
import {emitSynced, makeNamedAccount} from './mock-fetch'

/*
 * The provider pulls the whole app shell in through `#/state/util` and the
 * account factories. These mocks cut the tree back to the session lifecycle
 * itself, which is all these tests drive. They mirror provider-abort-test.tsx,
 * plus a stateful `#/state/persisted` (this suite drives cross-tab updates and
 * the expiry rescue's fresh persisted read) and an observable
 * `emitSessionDropped`.
 */
const mockPersisted: {session: Schema['session']; latest: Schema['session']} = {
  session: {accounts: [], currentAccount: undefined},
  latest: {accounts: [], currentAccount: undefined},
}
/*
 * Every registered listener is kept, not just the newest. The provider's
 * subscription effect re-runs on every state change, so a callback captured
 * before a dispatch is exactly the stale-closure case the shouldActivate guard
 * exists to catch.
 */
const mockPersistedListeners: ((value: Schema['session']) => void)[] = []
/** Every session value the provider wrote, oldest first. */
const mockPersistedWrites: Schema['session'][] = []
jest.mock('#/state/persisted', () => {
  const {
    defaults,
  }: typeof import('#/state/persisted/schema') = require('#/state/persisted/schema')
  return {
    defaults,
    get: (key: string) =>
      key === 'session'
        ? mockPersisted.session
        : defaults[key as keyof typeof defaults],
    readLatest: (key: string) =>
      key === 'session'
        ? mockPersisted.latest
        : defaults[key as keyof typeof defaults],
    write: (key: string, value: Schema['session']) => {
      if (key === 'session') {
        mockPersistedWrites.push(value)
        mockPersisted.latest = value
      }
      return Promise.resolve()
    },
    onUpdate: (_key: string, cb: (value: Schema['session']) => void) => {
      mockPersistedListeners.push(cb)
      return () => {}
    },
  }
})
jest.mock('#/state/util', () => ({useCloseAllActiveElements: () => () => {}}))
jest.mock('#/components/dialogs/Context', () => ({
  useGlobalDialogsControlContext: () => ({signinDialogControl: {open() {}}}),
}))
jest.mock('#/analytics', () => ({
  AnalyticsContext: ({children}: {children: React.ReactNode}) => children,
  useAnalyticsBase: () => ({metric() {}, logger: {debug() {}, error() {}}}),
  utils: {accountToSessionMetadata: () => ({}), useMeta: () => undefined},
}))
jest.mock('#/state/shell/onboarding', () => ({
  useOnboardingDispatch: () => () => {},
}))
const mockClearAgeAssuranceServerDataForDid = jest.fn()
jest.mock('#/ageAssurance/data', () => ({
  clearAgeAssuranceServerDataForAll: () => {},
  clearAgeAssuranceServerDataForDid: (...args: unknown[]) =>
    mockClearAgeAssuranceServerDataForDid(...args),
}))
jest.mock('#/lib/persisted-query-storage', () => ({
  clearPersistedQueryStorage: () => Promise.resolve(),
}))
jest.mock('#/lib/notifications/notifications', () => ({
  unregisterPushToken: () => Promise.resolve(),
}))
jest.mock('jwt-decode', () => ({jwtDecode: () => ({})}))

const mockEmitSessionDropped = jest.fn()
jest.mock('#/state/events', () => ({
  emitSessionDropped: () => mockEmitSessionDropped(),
  emitNetworkConfirmed: () => {},
  emitNetworkLost: () => {},
}))

const mockLogin = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const mockResume = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const mockDisposeBundle = jest.fn<(bundle: unknown) => void>()
const mockRetireBundle = jest.fn<(bundle: unknown) => void>()
jest.mock('../session-core', () => ({
  ...jest.requireActual<object>('../session-core'),
  createSessionBundleAndLogin: (...args: unknown[]) => mockLogin(...args),
  createSessionBundleAndResume: (...args: unknown[]) => mockResume(...args),
  disposeBundle: (bundle: unknown) => mockDisposeBundle(bundle),
  retireBundle: (bundle: unknown) => mockRetireBundle(bundle),
}))
jest.mock('../create-account', () => ({
  createSessionBundleAndCreateAccount: () => new Promise(() => {}),
}))

/*
 * The pool's own behaviour is pinned by secondary-sessions-test. Here a fake
 * records how the provider drives it, and hands back the provider's callback so
 * a test can report a change as a secondary session would. Like the real pool,
 * it holds back `getClients` for an account being handed off until the
 * hand-off ends, then rejects it as evicted.
 */
type FakePool = {
  onSessionChange: OnSecondarySessionChange
  calls: string[]
  sync: jest.Mock<
    (
      accounts: readonly SessionAccount[],
      currentDid: string | undefined,
    ) => void
  >
  getClients: jest.Mock<(account: SessionAccount) => Promise<unknown>>
  /** Accounts being handed off, with what their hand-offs wait on. */
  handoffs: Map<string, {count: number; ended: Promise<void>; end: () => void}>
}
const mockPools: FakePool[] = []
jest.mock('../secondary-sessions', () => {
  const actual = jest.requireActual<typeof import('../secondary-sessions')>(
    '../secondary-sessions',
  )
  return {
    ...actual,
    SecondarySessionPool: class {
      constructor(onSessionChange: OnSecondarySessionChange) {
        const pool: FakePool = {
          onSessionChange,
          calls: [],
          sync: jest.fn(),
          handoffs: new Map(),
          getClients: jest.fn(async (account: SessionAccount) => {
            const handoff = pool.handoffs.get(account.did)
            if (handoff) {
              await handoff.ended
              throw new actual.SecondarySessionEvictedError(account.did)
            }
            return {did: account.did, pdsClient: {name: 'secondary'}}
          }),
        }
        mockPools.push(pool)
        return {
          sync: (
            accounts: readonly SessionAccount[],
            currentDid: string | undefined,
          ) => {
            pool.calls.push('sync')
            pool.sync(accounts, currentDid)
          },
          handOff: (did: string) => {
            pool.calls.push(`handOff ${did}`)
            let handoff = pool.handoffs.get(did)
            if (!handoff) {
              let end!: () => void
              const ended = new Promise<void>(resolve => {
                end = resolve
              })
              handoff = {count: 0, ended, end}
              pool.handoffs.set(did, handoff)
            }
            const current = handoff
            current.count++
            return () => {
              pool.calls.push(`end handOff ${did}`)
              if (--current.count === 0) {
                pool.handoffs.delete(did)
                current.end()
              }
            }
          },
          evict: (did: string) => pool.calls.push(`evict ${did}`),
          evictAll: () => pool.calls.push('evictAll'),
          getClients: (account: SessionAccount) => pool.getClients(account),
        }
      }
    },
  }
})

import {
  Provider,
  SecondaryAccountSignedOutError,
  useSession,
  useSessionApi,
} from '#/state/session'
import {type OnSecondarySessionChange} from '#/state/session/secondary-sessions'
import {type SessionApiContext} from '#/state/session/types'

function makeBundle(account: SessionAccount) {
  const session: SessionData = {
    accessJwt: account.accessJwt ?? '',
    refreshJwt: account.refreshJwt ?? '',
    handle: account.handle as `${string}.${string}`,
    did: account.did,
    active: true,
    service: account.service,
  }
  return {
    session: {destroyed: false, session},
    appviewClient: {name: `appview ${account.did}`},
    pdsClient: {name: `pds ${account.did}`},
    chatClient: {name: `chat ${account.did}`},
    service: new URL(account.service),
  }
}

/** Alice is current; Bob is signed in too. */
async function renderAliceAndBob() {
  let api!: SessionApiContext
  let session!: ReturnType<typeof useSession>
  function Probe() {
    api = useSessionApi()
    session = useSession()
    return null
  }
  render(
    <Provider>
      <Probe />
    </Provider>,
  )
  const alice = makeNamedAccount('alice')
  const bob = makeNamedAccount('bob')
  const bundles = new Map<string, ReturnType<typeof makeBundle>>()
  for (const account of [bob, alice]) {
    const bundle = makeBundle(account)
    bundles.set(account.did, bundle)
    mockLogin.mockImplementationOnce(() => Promise.resolve({bundle, account}))
    await act(async () => {
      await api.login({} as never, 'LoginForm')
    })
  }
  return {
    alice,
    bob,
    api: () => api,
    accounts: () => session.accounts,
    pool: mockPools[mockPools.length - 1],
    /** The live bundle each account was logged in with. */
    bundleOf: (account: SessionAccount) => bundles.get(account.did)!,
  }
}

beforeEach(() => {
  mockPersisted.session = {accounts: [], currentAccount: undefined}
  mockPersisted.latest = {accounts: [], currentAccount: undefined}
  mockPersistedListeners.length = 0
  mockPersistedWrites.length = 0
  mockPools.length = 0
  mockLogin.mockReset()
  mockResume.mockReset()
  mockDisposeBundle.mockReset()
  mockRetireBundle.mockReset()
  mockEmitSessionDropped.mockReset()
  mockClearAgeAssuranceServerDataForDid.mockReset()
})

describe('secondary sessions', () => {
  it('syncs the pool inside the dispatch that signs everyone out', async () => {
    const {api, pool} = await renderAliceAndBob()

    act(() => {
      api().logoutEveryAccount('Settings')
      // Before any render or effect: the store change reached the pool.
      expect(pool.sync).toHaveBeenLastCalledWith(
        [
          expect.objectContaining({
            did: 'did:plc:alice',
            refreshJwt: undefined,
          }),
          expect.objectContaining({did: 'did:plc:bob', refreshJwt: undefined}),
        ],
        undefined,
      )
    })
  })

  describe('switching to an account', () => {
    /** Start switching to Bob, with a resume that settles when told to. */
    async function startSwitchToBob() {
      const rendered = await renderAliceAndBob()
      const {api, bob} = rendered
      let finishResume!: () => void
      let failResume!: () => void
      mockResume.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finishResume = () =>
              resolve({bundle: makeBundle(bob), account: bob})
            failResume = () => reject(new Error('resume failed'))
          }),
      )
      let resumed!: Promise<void>
      act(() => {
        resumed = api().resumeSession(bob)
      })
      // Asked for while the switch is in flight.
      const clients = api().getAccountClients(bob.did)
      // Settles inside an `act` below; asserted on afterwards.
      clients.catch(() => {})
      return {
        ...rendered,
        clients,
        finishResume: () => finishResume(),
        failResume: () => failResume(),
        resumed: () => resumed,
      }
    }

    it('hands the account off before resuming it', async () => {
      const {bob, pool, finishResume, resumed} = await startSwitchToBob()

      expect(pool.calls).toContain(`handOff ${bob.did}`)
      expect(pool.handoffs.has(bob.did)).toBe(true)
      await act(async () => {
        finishResume()
        await resumed()
      })
      expect(pool.handoffs.has(bob.did)).toBe(false)
    })

    it('answers a request for its clients with the live bundle once it lands', async () => {
      const {bob, clients, finishResume, resumed} = await startSwitchToBob()

      await act(async () => {
        finishResume()
        await resumed()
      })

      await expect(clients).resolves.toMatchObject({
        did: bob.did,
        pdsClient: {name: `pds ${bob.did}`},
      })
    })

    it('answers with a secondary session once the switch fails', async () => {
      const {bob, pool, clients, failResume, resumed} = await startSwitchToBob()

      await act(async () => {
        failResume()
        await expect(resumed()).rejects.toThrow('resume failed')
      })

      expect(pool.handoffs.has(bob.did)).toBe(false)
      await expect(clients).resolves.toMatchObject({
        did: bob.did,
        pdsClient: {name: 'secondary'},
      })
    })

    it('answers with a secondary session once the switch is superseded', async () => {
      const {alice, api, bob, pool, clients, finishResume, resumed} =
        await startSwitchToBob()
      mockResume.mockImplementationOnce(() =>
        Promise.resolve({bundle: makeBundle(alice), account: alice}),
      )

      await act(async () => {
        // Switching back to Alice aborts the switch to Bob.
        const toAlice = api().resumeSession(alice)
        finishResume()
        await Promise.all([toAlice, resumed()])
      })

      expect(pool.handoffs.has(bob.did)).toBe(false)
      await expect(clients).resolves.toMatchObject({
        did: bob.did,
        pdsClient: {name: 'secondary'},
      })
    })

    it('reports the account signed out once it was removed during the switch', async () => {
      const {api, bob, pool, clients, finishResume, resumed} =
        await startSwitchToBob()

      await act(async () => {
        api().removeAccount(bob)
        finishResume()
        await resumed()
      })

      expect(pool.handoffs.has(bob.did)).toBe(false)
      await expect(clients).rejects.toBeInstanceOf(
        SecondaryAccountSignedOutError,
      )
    })

    it('builds no secondary session while the switch is in flight', async () => {
      const {pool, finishResume, resumed} = await startSwitchToBob()
      await new Promise(resolve => setTimeout(resolve, 0))

      // The only attempt so far is the one held back by the hand-off.
      expect(pool.getClients).toHaveBeenCalledTimes(1)
      await act(async () => {
        finishResume()
        await resumed()
      })
      expect(pool.getClients).toHaveBeenCalledTimes(1)
    })
  })

  describe('replacing the live bundle', () => {
    /*
     * From the dispatch that replaces it, a secondary session may be built from
     * the stored tokens it holds, so it must stop refreshing then and there,
     * not once the disposal effect runs.
     */
    it('retires it inside the dispatch that replaces it', async () => {
      const {alice, bob, bundleOf} = await renderAliceAndBob()
      mockResume.mockImplementationOnce(() => new Promise(() => {}))

      act(() => {
        mockPersistedListeners[mockPersistedListeners.length - 1]({
          accounts: [bob, alice],
          currentAccount: bob,
        })
        expect(mockRetireBundle).toHaveBeenCalledWith(bundleOf(alice))
        expect(mockDisposeBundle).not.toHaveBeenCalledWith(bundleOf(alice))
      })
    })

    it('retires it inside the dispatch that signs its account out', async () => {
      const {alice, api, bundleOf} = await renderAliceAndBob()

      act(() => {
        api().logoutCurrentAccount('Settings')
        expect(mockRetireBundle).toHaveBeenCalledWith(bundleOf(alice))
        expect(mockDisposeBundle).not.toHaveBeenCalledWith(bundleOf(alice))
      })
    })

    it('disposes it once the switch commits, though its account stays signed in', async () => {
      const {alice, api, bob, bundleOf} = await renderAliceAndBob()
      mockResume.mockImplementationOnce(() =>
        Promise.resolve({bundle: makeBundle(bob), account: bob}),
      )

      await act(async () => {
        await api().resumeSession(bob)
      })

      expect(mockDisposeBundle).toHaveBeenCalledWith(bundleOf(alice))
    })

    it('disposes it once its account signed out', async () => {
      const {alice, api, bundleOf} = await renderAliceAndBob()

      act(() => {
        api().logoutCurrentAccount('Settings')
      })

      expect(mockDisposeBundle).toHaveBeenCalledWith(bundleOf(alice))
    })
  })

  it('stores a rotation reported by a secondary session', async () => {
    const {bob, accounts, pool} = await renderAliceAndBob()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'updated',
        previousRefreshJwt: refreshJwtOf(bob)!,
        account: {...bob, refreshJwt: 'bob-refresh-2'},
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(
      'bob-refresh-2',
    )
  })

  it('adopts a newer stored generation when a secondary token is rejected', async () => {
    const {alice, bob, accounts, pool} = await renderAliceAndBob()
    // Another tab rotated Bob's token; this tab has not heard yet.
    const rotatedElsewhere = {...bob, refreshJwt: 'bob-refresh-other-tab'}
    mockPersisted.latest = {
      accounts: [alice, rotatedElsewhere],
      currentAccount: alice,
    }
    const reportFailure = jest.fn()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'expired',
        refreshJwt: refreshJwtOf(bob)!,
        reportFailure,
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(
      'bob-refresh-other-tab',
    )
    // Like the live bundle, a rescued session reports no failure.
    expect(reportFailure).not.toHaveBeenCalled()
  })

  it('signs out a secondary account whose token is rejected with nothing newer', async () => {
    const {bob, accounts, pool} = await renderAliceAndBob()
    const reportFailure = jest.fn()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'expired',
        refreshJwt: refreshJwtOf(bob)!,
        reportFailure,
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(undefined)
    // Reported like the live bundle's expiry, against the tokens it held.
    expect(reportFailure).toHaveBeenCalledTimes(1)
    expect(reportFailure).toHaveBeenCalledWith({
      phase: 'active',
      matchesCurrentSnapshot: true,
      matchesPersistedSnapshot: true,
    })
    expect(mockEmitSessionDropped).not.toHaveBeenCalled()
  })

  it('hands out the live bundle’s clients for the current account', async () => {
    const {alice, api, pool} = await renderAliceAndBob()

    const clients = await api().getAccountClients(alice.did)

    expect(clients).toMatchObject({
      did: alice.did,
      pdsClient: {name: `pds ${alice.did}`},
    })
    expect(pool.getClients).not.toHaveBeenCalled()
  })

  it('reads a secondary account as stored when asked, not as rendered', async () => {
    const {bob, api, pool} = await renderAliceAndBob()
    const getAccountClients = api().getAccountClients
    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'updated',
        previousRefreshJwt: refreshJwtOf(bob)!,
        account: {...bob, refreshJwt: 'bob-refresh-2'},
      })
    })

    await getAccountClients(bob.did)

    expect(pool.getClients).toHaveBeenCalledWith(
      expect.objectContaining({refreshJwt: 'bob-refresh-2'}),
    )
  })

  describe('an account another tab changed before this tab heard of it', () => {
    it('is acted as with the tokens the other tab rotated it to', async () => {
      const {alice, bob, api, pool} = await renderAliceAndBob()
      mockPersisted.latest = {
        accounts: [alice, {...bob, refreshJwt: 'bob-refresh-2'}],
        currentAccount: alice,
      }

      await api().getAccountClients(bob.did)

      expect(pool.getClients).toHaveBeenCalledWith(
        expect.objectContaining({refreshJwt: 'bob-refresh-2'}),
      )
    })

    it('is not acted as once the other tab signed it out', async () => {
      const {alice, bob, api, pool} = await renderAliceAndBob()
      mockPersisted.latest = {
        accounts: [
          alice,
          {...bob, accessJwt: undefined, refreshJwt: undefined},
        ],
        currentAccount: alice,
      }

      await api().getAccountClients(bob.did)

      // The pool refuses an account without tokens, see secondary-sessions-test.
      expect(pool.getClients).toHaveBeenCalledWith(
        expect.objectContaining({did: bob.did, refreshJwt: undefined}),
      )
    })

    it('is not acted as once the other tab removed it', async () => {
      const {alice, bob, api, pool} = await renderAliceAndBob()
      mockPersisted.latest = {accounts: [alice], currentAccount: alice}

      await expect(api().getAccountClients(bob.did)).rejects.toBeInstanceOf(
        SecondaryAccountSignedOutError,
      )
      expect(pool.getClients).not.toHaveBeenCalled()
    })
  })

  it('clears the age assurance data of an account whose secondary token is rejected', async () => {
    const {bob, pool} = await renderAliceAndBob()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'expired',
        refreshJwt: refreshJwtOf(bob)!,
      })
    })

    expect(mockClearAgeAssuranceServerDataForDid).toHaveBeenCalledWith({
      did: bob.did,
    })
  })

  describe('a secondary rotation written by a tab that has not synced yet', () => {
    function rotate(pool: FakePool, account: SessionAccount) {
      act(() => {
        pool.onSessionChange(account.did, {
          type: 'updated',
          previousRefreshJwt: refreshJwtOf(account)!,
          account: {...account, refreshJwt: `${account.handle}-refresh-2`},
        })
      })
      return mockPersistedWrites[mockPersistedWrites.length - 1]
    }

    it('is written while storage still holds the token it replaced', async () => {
      const {bob, pool} = await renderAliceAndBob()

      const written = rotate(pool, bob)

      expect(written.accounts.find(a => a.did === bob.did)?.refreshJwt).toBe(
        'bob.test-refresh-2',
      )
    })

    it('does not bring back an account another tab removed', async () => {
      const {alice, bob, pool} = await renderAliceAndBob()
      mockPersisted.latest = {accounts: [alice], currentAccount: alice}

      const written = rotate(pool, bob)

      expect(written.accounts.map(a => a.did)).toEqual([alice.did])
    })

    it('does not sign back in an account another tab signed out', async () => {
      const {alice, bob, pool} = await renderAliceAndBob()
      const bobSignedOut = {...bob, accessJwt: undefined, refreshJwt: undefined}
      mockPersisted.latest = {
        accounts: [alice, bobSignedOut],
        currentAccount: alice,
      }

      const written = rotate(pool, bob)

      expect(written.accounts.find(a => a.did === bob.did)).toEqual(
        bobSignedOut,
      )
    })

    it('keeps the account another tab made current while this tab adopts it', async () => {
      const {alice, bob, pool, accounts} = await renderAliceAndBob()
      // Another tab switched to Bob; this tab resumes him meanwhile.
      mockResume.mockImplementationOnce(() => new Promise(() => {}))
      const synced = {accounts: [alice, bob], currentAccount: bob}
      act(() => {
        emitSynced(mockPersisted, mockPersistedListeners, synced)
      })
      expect(accounts().length).toBe(2)

      const written = rotate(pool, alice)

      expect(written.accounts.find(a => a.did === alice.did)?.refreshJwt).toBe(
        'alice.test-refresh-2',
      )
      expect(written.currentAccount?.did).toBe(bob.did)
    })
  })
})
