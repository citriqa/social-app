import {type SessionData} from '@atproto/lex-password-session'
import {beforeEach, describe, expect, it, jest} from '@jest/globals'
import {act, render} from '@testing-library/react-native'

import {type Schema} from '#/state/persisted/schema'
import {refreshJwtOf, type SessionAccount} from '../types'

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
    write: () => Promise.resolve(),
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
jest.mock('#/ageAssurance/data', () => ({
  clearAgeAssuranceServerDataForAll: () => {},
  clearAgeAssuranceServerDataForDid: () => {},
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
jest.mock('../session-core', () => ({
  ...jest.requireActual<object>('../session-core'),
  createSessionBundleAndLogin: (...args: unknown[]) => mockLogin(...args),
  createSessionBundleAndResume: (...args: unknown[]) => mockResume(...args),
  disposeBundle: () => {},
}))
jest.mock('../create-account', () => ({
  createSessionBundleAndCreateAccount: () => new Promise(() => {}),
}))

/*
 * The pool's own behaviour is pinned by secondary-sessions-test. Here a fake
 * records how the provider drives it, and hands back the provider's callback so
 * a test can report a change as a secondary session would.
 */
type FakePool = {
  onSessionChange: OnSecondarySessionChange
  calls: string[]
  sync: jest.Mock<(accounts: readonly SessionAccount[]) => void>
  getClients: jest.Mock<(account: SessionAccount) => Promise<unknown>>
}
const mockPools: FakePool[] = []
jest.mock('../secondary-sessions', () => {
  const actual = jest.requireActual<object>('../secondary-sessions')
  return {
    ...actual,
    SecondarySessionPool: class {
      constructor(onSessionChange: OnSecondarySessionChange) {
        const pool: FakePool = {
          onSessionChange,
          calls: [],
          sync: jest.fn(),
          getClients: jest.fn(() => Promise.resolve({})),
        }
        mockPools.push(pool)
        return {
          sync: (accounts: readonly SessionAccount[]) => {
            pool.calls.push('sync')
            pool.sync(accounts)
          },
          evict: (did: string) => pool.calls.push(`evict ${did}`),
          evictAll: () => pool.calls.push('evictAll'),
          getClients: (account: SessionAccount) => pool.getClients(account),
        }
      }
    },
  }
})

import {Provider, useSession, useSessionApi} from '#/state/session'
import {type OnSecondarySessionChange} from '#/state/session/secondary-sessions'
import {type SessionApiContext} from '#/state/session/types'

const SERVICE = 'https://bsky.social/'

function makeAccount(
  name: string,
  overrides: Partial<SessionAccount> = {},
): SessionAccount {
  return {
    service: SERVICE,
    did: `did:plc:${name}`,
    handle: `${name}.test`,
    email: `${name}@example.com`,
    emailConfirmed: true,
    emailAuthFactor: false,
    refreshJwt: `${name}-refresh-jwt-1`,
    accessJwt: `${name}-access-jwt-1`,
    signupQueued: false,
    active: true,
    status: undefined,
    pdsUrl: undefined,
    isSelfHosted: false,
    ...overrides,
  }
}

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
  const alice = makeAccount('alice')
  const bob = makeAccount('bob')
  for (const account of [bob, alice]) {
    mockLogin.mockImplementationOnce(() =>
      Promise.resolve({bundle: makeBundle(account), account}),
    )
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
  }
}

beforeEach(() => {
  mockPersisted.session = {accounts: [], currentAccount: undefined}
  mockPersisted.latest = {accounts: [], currentAccount: undefined}
  mockPersistedListeners.length = 0
  mockPools.length = 0
  mockLogin.mockReset()
  mockResume.mockReset()
})

describe('secondary sessions', () => {
  it('syncs the pool inside the dispatch that signs everyone out', async () => {
    const {api, pool} = await renderAliceAndBob()

    act(() => {
      api().logoutEveryAccount('Settings')
      // Before any render or effect: the store change reached the pool.
      expect(pool.sync).toHaveBeenLastCalledWith([
        expect.objectContaining({did: 'did:plc:alice', refreshJwt: undefined}),
        expect.objectContaining({did: 'did:plc:bob', refreshJwt: undefined}),
      ])
    })
  })

  it('evicts an account’s secondary session before switching to it', async () => {
    const {api, bob, pool} = await renderAliceAndBob()
    let finishResume!: () => void
    mockResume.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishResume = () => resolve({bundle: makeBundle(bob), account: bob})
        }),
    )

    let resumed!: Promise<void>
    act(() => {
      resumed = api().resumeSession(bob)
    })

    expect(pool.calls).toContain(`evict ${bob.did}`)
    await act(async () => {
      finishResume()
      await resumed
    })
  })

  it('stores a rotation reported by a secondary session', async () => {
    const {bob, accounts, pool} = await renderAliceAndBob()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'updated',
        previousRefreshJwt: refreshJwtOf(bob)!,
        account: {...bob, refreshJwt: 'bob-refresh-jwt-2'},
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(
      'bob-refresh-jwt-2',
    )
  })

  it('adopts a newer stored generation when a secondary token is rejected', async () => {
    const {alice, bob, accounts, pool} = await renderAliceAndBob()
    // Another tab rotated Bob's token; this tab has not heard yet.
    const rotatedElsewhere = {...bob, refreshJwt: 'bob-refresh-jwt-other-tab'}
    mockPersisted.latest = {
      accounts: [alice, rotatedElsewhere],
      currentAccount: alice,
    }

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'expired',
        refreshJwt: refreshJwtOf(bob)!,
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(
      'bob-refresh-jwt-other-tab',
    )
  })

  it('signs out a secondary account whose token is rejected with nothing newer', async () => {
    const {bob, accounts, pool} = await renderAliceAndBob()

    act(() => {
      pool.onSessionChange(bob.did, {
        type: 'expired',
        refreshJwt: refreshJwtOf(bob)!,
      })
    })

    expect(accounts().find(a => a.did === bob.did)?.refreshJwt).toBe(undefined)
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
        account: {...bob, refreshJwt: 'bob-refresh-jwt-2'},
      })
    })

    await getAccountClients(bob.did)

    expect(pool.getClients).toHaveBeenCalledWith(
      expect.objectContaining({refreshJwt: 'bob-refresh-jwt-2'}),
    )
  })
})
