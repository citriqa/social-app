import {type Client} from '@atproto/lex'
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'
import {act, render} from '@testing-library/react-native'

import {type Schema} from '#/state/persisted/schema'
import {com} from '#/lexicons'
import {type SessionAccount} from '../types'
import {
  emitSynced,
  json,
  makeDidDoc,
  makeNamedAccount,
  SERVICE,
} from './mock-fetch'

/*
 * Drives the real provider, session core, secondary pool and server sign-out
 * over a simulated PDS, to check that no two sessions spend the same refresh
 * token and that a sign-out revokes the token a refresh in flight rotates to.
 * Only the network, storage and the app shell are stubbed. The simulated PDS
 * rotates refresh tokens with no reuse grace: a refresh token is valid exactly
 * once.
 */

const mockPersisted: {session: Schema['session']; latest: Schema['session']} = {
  session: {accounts: [], currentAccount: undefined},
  latest: {accounts: [], currentAccount: undefined},
}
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
    write: (key: string, value: Schema['session']) => {
      if (key === 'session') {
        mockPersisted.latest = value
      }
      return Promise.resolve()
    },
    onUpdate: (_key: string, cb: (value: Schema['session']) => void) => {
      mockPersistedListeners.push(cb)
      return () => {
        mockPersistedListeners.splice(mockPersistedListeners.indexOf(cb), 1)
      }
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
  features: {refresh: () => Promise.resolve()},
}))
jest.mock('#/state/shell/onboarding', () => ({
  useOnboardingDispatch: () => () => {},
}))
jest.mock('#/ageAssurance/data', () => ({
  clearAgeAssuranceServerDataForAll: () => {},
  clearAgeAssuranceServerDataForDid: () => {},
  prefetchAgeAssuranceServerData: () => Promise.resolve(),
}))
jest.mock('#/lib/persisted-query-storage', () => ({
  clearPersistedQueryStorage: () => Promise.resolve(),
}))
/*
 * Stands in for unregistering the push token: one authenticated request per
 * account, so the access token it is sent with can be observed.
 */
jest.mock('#/lib/notifications/notifications', () => {
  const {com} = require('#/lexicons') as typeof import('#/lexicons')
  return {
    unregisterPushToken: async (clients: {client: Client}[]) => {
      for (const {client} of clients) {
        await client.call(com.atproto.server.getSession, {}).catch(() => {})
      }
    },
  }
})
jest.mock('#/state/events', () => ({
  emitSessionDropped: () => {},
  emitNetworkConfirmed: () => {},
  emitNetworkLost: () => {},
}))
jest.mock('../moderation', () => ({
  configureModerationForAccount: () => {},
  configureModerationForGuest: () => {},
  configureLabelersForAccount: () => {},
}))
jest.mock('../diagnostics', () => ({
  ...jest.requireActual<object>('../diagnostics'),
  reportSessionFailure: () => {},
}))
jest.mock('../create-account', () => ({
  createSessionBundleAndCreateAccount: () => new Promise(() => {}),
}))
jest.mock('jwt-decode', () => ({jwtDecode: () => ({})}))
/** Access tokens in here count as locally expired. */
const mockExpired = new Set<string>()
jest.mock('#/lib/jwt', () => ({
  isJwtExpired: (token: string) => mockExpired.has(token),
}))
jest.mock('../network', () => ({
  networkAwareFetch: (input: URL | string, init?: RequestInit) =>
    mockServer.fetch(input, init),
}))

/** A PDS whose refresh tokens can each be used once. */
class FakePds {
  /** The one refresh token the server accepts, per DID. */
  valid = new Map<string, string>()
  /** Access tokens the server rejects as expired. */
  expiredAccess = new Set<string>()
  generation = new Map<string, number>()
  /** Every refresh, with the token it presented, in order of arrival. */
  refreshes: {token: string; ok?: boolean}[] = []
  /** Tokens deleteSession was called with and accepted. */
  revoked: string[] = []
  /**
   * Whether a refresh token stays usable after it was refreshed, as within a
   * real server's grace period. Refreshing it again starts a new generation.
   */
  graceWindow = false
  /** Replaced refresh tokens still in their grace period, and their DIDs. */
  grace = new Map<string, string>()
  /** Access tokens getSession accepted, in order. */
  authorized: string[] = []
  holding = false
  private held: (() => void)[] = []

  reset() {
    this.valid.clear()
    this.expiredAccess.clear()
    this.generation.clear()
    this.refreshes = []
    this.revoked = []
    this.graceWindow = false
    this.grace.clear()
    this.authorized = []
    this.holding = false
    this.held = []
  }

  signIn(account: SessionAccount) {
    this.valid.set(account.did, account.refreshJwt!)
  }

  hold() {
    this.holding = true
  }

  /** Answer every held refresh, oldest first, and stop holding. */
  async release() {
    this.holding = false
    const held = this.held
    this.held = []
    for (const answer of held) {
      answer()
      await Promise.resolve()
    }
  }

  refreshesOf(token: string) {
    return this.refreshes.filter(r => r.token === token)
  }

  /** Start the next generation of the account's session. */
  private issue(did: string) {
    const name = did.split(':')[2]
    const n = (this.generation.get(did) ?? 1) + 1
    this.generation.set(did, n)
    const refreshJwt = `${name}-refresh-${n}`
    this.valid.set(did, refreshJwt)
    return {
      accessJwt: `${name}-access-${n}`,
      refreshJwt,
      handle: `${name}.test`,
      did,
      email: `${name}@example.com`,
      emailConfirmed: true,
      didDoc: makeDidDoc(SERVICE, did),
      active: true,
    }
  }

  fetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = input instanceof URL ? input.href : input
    const nsid = url.split('/xrpc/')[1]?.split('?')[0]
    const auth =
      new Headers(init.headers).get('authorization')?.replace(/^Bearer /, '') ??
      ''
    if (nsid === 'com.atproto.server.refreshSession') {
      const record: {token: string; ok?: boolean} = {token: auth}
      this.refreshes.push(record)
      // The token is spent on arrival; only the answer is held back.
      const did =
        [...this.valid].find(([, t]) => t === auth)?.[0] ?? this.grace.get(auth)
      record.ok = !!did
      if (did && this.graceWindow) {
        this.grace.set(auth, did)
      }
      const session = did ? this.issue(did) : undefined
      if (this.holding) {
        await new Promise<void>(resolve => this.held.push(resolve))
      }
      if (!session) {
        return json(
          {error: 'ExpiredToken', message: 'Token has been revoked'},
          400,
        )
      }
      return json(session)
    }
    if (nsid === 'com.atproto.server.deleteSession') {
      if (this.grace.delete(auth)) {
        this.revoked.push(auth)
        return json({})
      }
      const did = [...this.valid].find(([, t]) => t === auth)?.[0]
      if (!did) {
        return json(
          {error: 'ExpiredToken', message: 'Token has been revoked'},
          400,
        )
      }
      this.valid.delete(did)
      this.revoked.push(auth)
      return json({})
    }
    if (this.expiredAccess.has(auth)) {
      return json({error: 'ExpiredToken', message: 'Token expired'}, 400)
    }
    if (nsid === 'com.atproto.server.getSession') {
      this.authorized.push(auth)
      const name = auth.split('-')[0]
      return json({
        did: `did:plc:${name}`,
        handle: `${name}.test`,
        email: `${name}@example.com`,
        emailConfirmed: true,
        active: true,
      })
    }
    return json({})
  }
}

const mockServer = new FakePds()

import {Provider, useSession, useSessionApi} from '#/state/session'
import {type SessionApiContext} from '#/state/session/types'

/** Let promise chains and fetches settle. */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  })
}

/**
 * Render the provider over stored `accounts`, and make `current`, if given, the
 * current account through a fast-path resume (no network).
 */
async function renderWith(
  accounts: SessionAccount[],
  current: SessionAccount | undefined,
) {
  for (const account of accounts) {
    if (account.refreshJwt) {
      mockServer.signIn(account)
    }
  }
  mockPersisted.session = {accounts, currentAccount: current}
  mockPersisted.latest = mockPersisted.session
  let api!: SessionApiContext
  let session!: ReturnType<typeof useSession>
  function Probe() {
    api = useSessionApi()
    session = useSession()
    return null
  }
  const rendered = render(
    <Provider>
      <Probe />
    </Provider>,
  )
  if (current) {
    await act(async () => {
      await api.resumeSession(current)
    })
  }
  expect(session.currentAccount?.did).toBe(current?.did)
  return {
    api: () => api,
    session: () => session,
    stored: (did: string) => session.accounts.find(a => a.did === did),
    unmount: rendered.unmount,
  }
}

let unmount: (() => void) | undefined

beforeEach(() => {
  mockServer.reset()
  mockExpired.clear()
})

afterEach(async () => {
  await mockServer.release()
  await flush()
  unmount?.()
  unmount = undefined
})

describe('signing out on the server', () => {
  it('waits for the live bundle’s refresh when signing out of the current account', async () => {
    const alice = makeNamedAccount('alice')
    const r = await renderWith([alice], alice)
    unmount = r.unmount

    mockServer.hold()
    void act(() => {
      r.api()
        .refreshSession()
        .catch(() => {})
    })
    await flush()
    expect(mockServer.refreshesOf('alice-refresh-1').length).toBe(1)

    act(() => {
      r.api().logoutCurrentAccount('Settings')
    })
    await flush()
    // The sign-out must not refresh the token the live refresh is spending.
    expect(mockServer.refreshesOf('alice-refresh-1').length).toBe(1)

    await mockServer.release()
    await flush()
    // ...and revokes the token that refresh rotated to, without refreshing it.
    expect(mockServer.revoked).toEqual(['alice-refresh-2'])
    expect(mockServer.refreshesOf('alice-refresh-2')).toEqual([])
    expect(mockServer.valid.has(alice.did)).toBe(false)
  })

  it('also revokes the token a refresh in flight replaced', async () => {
    const alice = makeNamedAccount('alice')
    const r = await renderWith([alice], alice)
    unmount = r.unmount
    mockServer.graceWindow = true

    mockServer.hold()
    void act(() => {
      r.api()
        .refreshSession()
        .catch(() => {})
    })
    await flush()
    act(() => {
      r.api().logoutCurrentAccount('Settings')
    })
    await mockServer.release()
    await flush()

    // The replaced token is still in its grace period, so it is revoked too.
    expect(mockServer.revoked).toEqual(['alice-refresh-2', 'alice-refresh-1'])
    expect(mockServer.grace.size).toBe(0)
  })

  it('waits for the refresh of a live bundle rebuilt from tokens another tab rotated', async () => {
    const alice = makeNamedAccount('alice')
    const r = await renderWith([alice], alice)
    unmount = r.unmount

    // Another tab rotated Alice's tokens; this tab rebuilds onto them.
    mockServer.valid.set(alice.did, 'alice-refresh-9')
    const rotated = {
      ...alice,
      refreshJwt: 'alice-refresh-9',
      accessJwt: 'alice-access-9',
    }
    act(() => {
      emitSynced(mockPersisted, mockPersistedListeners, {
        accounts: [rotated],
        currentAccount: rotated,
      })
    })
    expect(r.session().currentAccount?.refreshJwt).toBe('alice-refresh-9')

    mockServer.hold()
    void act(() => {
      r.api()
        .refreshSession()
        .catch(() => {})
    })
    await flush()
    expect(mockServer.refreshesOf('alice-refresh-9').length).toBe(1)

    act(() => {
      r.api().logoutCurrentAccount('Settings')
    })
    await mockServer.release()
    await flush()

    expect(mockServer.revoked).toEqual(['alice-refresh-2'])
    expect(mockServer.valid.has(alice.did)).toBe(false)
  })

  it('waits for a switch’s resume when signing out of every account', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob', {accessJwt: 'bob-access-expired-1'})
    mockExpired.add('bob-access-expired-1')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount

    mockServer.hold()
    void act(() => {
      r.api()
        .resumeSession(r.stored(bob.did)!, true)
        .catch(() => {})
    })
    await flush()
    expect(mockServer.refreshesOf('bob-refresh-1').length).toBe(1)

    act(() => {
      r.api().logoutEveryAccount('Settings')
    })
    await flush()
    expect(mockServer.refreshesOf('bob-refresh-1').length).toBe(1)

    await mockServer.release()
    await flush()
    expect(mockServer.valid.has(bob.did)).toBe(false)
  })

  it('revokes only the current account when signing out of it', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount

    act(() => {
      r.api().logoutCurrentAccount('Settings')
    })
    await flush()

    expect(mockServer.revoked).toEqual(['alice-refresh-1'])
    expect(mockServer.refreshes).toEqual([])
    expect(mockServer.valid.has(bob.did)).toBe(true)
  })

  it('refreshes an expired access token to unregister push, then revokes both tokens', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob', {accessJwt: 'bob-access-expired-1'})
    mockExpired.add('bob-access-expired-1')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount
    mockServer.graceWindow = true

    act(() => {
      r.api().removeAccount(r.stored(bob.did)!)
    })
    await flush()

    expect(mockServer.authorized).toContain('bob-access-2')
    expect(mockServer.revoked).toEqual(['bob-refresh-2', 'bob-refresh-1'])
    expect(mockServer.valid.has(bob.did)).toBe(false)
    // The replaced token can no longer recreate the session.
    const retry = await mockServer.fetch(
      `${SERVICE}/xrpc/com.atproto.server.refreshSession`,
      {method: 'POST', headers: {authorization: 'Bearer bob-refresh-1'}},
    )
    expect(retry.status).toBe(400)
  })

  it('revokes a removed account with the token its secondary session rotated to', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount

    let clients!: Awaited<ReturnType<SessionApiContext['getAccountClients']>>
    await act(async () => {
      clients = await r.api().getAccountClients(bob.did)
    })
    // The server rejects the access token, so the secondary session refreshes.
    mockServer.expiredAccess.add('bob-access-1')
    mockServer.hold()
    void act(() => {
      clients.pdsClient.call(com.atproto.server.getSession, {}).catch(() => {})
    })
    await flush()

    act(() => {
      r.api().removeAccount(r.stored(bob.did)!)
    })
    await flush()
    expect(mockServer.refreshesOf('bob-refresh-1').length).toBe(1)

    await mockServer.release()
    await flush()
    expect(mockServer.revoked).toEqual(['bob-refresh-2'])
    expect(mockServer.valid.has(bob.did)).toBe(false)
  })

  it('revokes an account another tab added that this tab has not seen', async () => {
    const alice = makeNamedAccount('alice')
    const carol = makeNamedAccount('carol')
    const r = await renderWith([alice], alice)
    unmount = r.unmount

    // Another tab signed Carol in; this tab has not received the update yet.
    mockServer.signIn(carol)
    mockPersisted.latest = {
      accounts: [...mockPersisted.latest.accounts, carol],
      currentAccount: mockPersisted.latest.currentAccount,
    }

    act(() => {
      r.api().logoutEveryAccount('Settings')
    })
    await flush()

    // Storage signs Carol out...
    expect(
      mockPersisted.latest.accounts.find(a => a.did === carol.did)?.refreshJwt,
    ).toBeUndefined()
    // ...so her session must be revoked on the server too.
    expect(mockServer.valid.has(carol.did)).toBe(false)
  })

  it('revokes with the stored tokens when another tab rotated them', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount

    // Another tab's session of Bob rotated his tokens; not yet seen here.
    mockServer.valid.set(bob.did, 'bob-refresh-9')
    mockPersisted.latest = {
      accounts: mockPersisted.latest.accounts.map(a =>
        a.did === bob.did
          ? {...a, refreshJwt: 'bob-refresh-9', accessJwt: 'bob-access-9'}
          : a,
      ),
      currentAccount: mockPersisted.latest.currentAccount,
    }

    act(() => {
      r.api().logoutEveryAccount('Settings')
    })
    await flush()

    expect(mockServer.valid.has(bob.did)).toBe(false)
  })
})

describe('switching to an account another session is refreshing', () => {
  /*
   * A refresh that is never answered must not hold up a switch, so a switch
   * does not wait for it. The server accepts a just-replaced refresh token for
   * a grace period, and the late result is stored only while the account still
   * holds the token it consumed.
   */
  it('does not wait for a secondary session’s resume', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob', {accessJwt: 'bob-access-expired-1'})
    mockExpired.add('bob-access-expired-1')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount
    mockServer.graceWindow = true

    mockServer.hold()
    void act(() => {
      r.api()
        .getAccountClients(bob.did as never)
        .catch(() => {})
    })
    await flush()
    expect(mockServer.refreshesOf('bob-refresh-1').length).toBe(1)
    // Only that first refresh is held.
    mockServer.holding = false

    await act(async () => {
      await r.api().resumeSession(r.stored(bob.did)!, true)
    })
    expect(r.session().currentAccount?.did).toBe(bob.did)
    expect(r.stored(bob.did)?.refreshJwt).toBe('bob-refresh-3')

    // The held refresh lands late, and does not replace the newer tokens.
    await mockServer.release()
    await flush()
    expect(r.stored(bob.did)?.refreshJwt).toBe('bob-refresh-3')
  })

  it('does not wait for the replaced live bundle’s refresh when switching back', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount
    mockServer.graceWindow = true

    // Alice's access token expires while she is current; the live bundle refreshes.
    mockExpired.add('alice-access-1')
    mockServer.hold()
    void act(() => {
      r.api()
        .refreshSession()
        .catch(() => {})
    })
    await flush()
    expect(mockServer.refreshesOf('alice-refresh-1').length).toBe(1)
    mockServer.holding = false

    await act(async () => {
      await r.api().resumeSession(r.stored(bob.did)!, true)
    })
    await act(async () => {
      await r.api().resumeSession(r.stored(alice.did)!, true)
    })
    expect(r.session().currentAccount?.did).toBe(alice.did)
    expect(r.stored(alice.did)?.refreshJwt).toBe('alice-refresh-3')

    await mockServer.release()
    await flush()
    expect(r.stored(alice.did)?.refreshJwt).toBe('alice-refresh-3')
  })

  it('recovers from the late refresh’s tokens once the token it resumed with is rejected', async () => {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount

    // The live bundle refreshes while still current, and is then replaced.
    mockServer.expiredAccess.add('alice-access-1')
    mockServer.hold()
    void act(() => {
      r.api()
        .refreshSession()
        .catch(() => {})
    })
    await flush()
    mockServer.holding = false
    await act(async () => {
      await r.api().resumeSession(r.stored(bob.did)!, true)
    })

    // Switching back resumes from the stored token that refresh is spending.
    await act(async () => {
      await r.api().resumeSession(r.stored(alice.did)!, true)
    })
    expect(r.session().currentAccount?.did).toBe(alice.did)

    await mockServer.release()
    await flush()
    expect(r.stored(alice.did)?.refreshJwt).toBe('alice-refresh-2')

    // Its own refresh of the spent token is rejected, and it adopts the stored one.
    await act(async () => {
      const {pdsClient} = await r.api().getAccountClients(alice.did)
      await pdsClient.call(com.atproto.server.getSession, {}).catch(() => {})
    })
    await flush()
    expect(r.session().currentAccount?.did).toBe(alice.did)
    await act(async () => {
      const {pdsClient} = await r.api().getAccountClients(alice.did)
      await pdsClient.call(com.atproto.server.getSession, {})
    })
    expect(mockServer.authorized).toContain('alice-access-2')
  })
})

describe('switching to an account rotated since the caller read it', () => {
  async function rotateBobInPool() {
    const alice = makeNamedAccount('alice')
    const bob = makeNamedAccount('bob')
    const r = await renderWith([alice, bob], alice)
    unmount = r.unmount
    // E.g. captured when the account switcher was opened.
    const capturedBob = r.stored(bob.did)!

    let clients!: Awaited<ReturnType<SessionApiContext['getAccountClients']>>
    await act(async () => {
      clients = await r.api().getAccountClients(bob.did)
    })
    // The server rejects the access token, so the pool session refreshes.
    mockServer.expiredAccess.add('bob-access-1')
    await act(async () => {
      await clients.pdsClient.call(com.atproto.server.getSession, {})
    })
    await flush()
    expect(r.stored(bob.did)?.refreshJwt).toBe('bob-refresh-2')
    return {r, capturedBob}
  }

  it('resumes from the stored tokens, not the spent ones it was handed', async () => {
    const {r, capturedBob} = await rotateBobInPool()

    await act(async () => {
      await r.api().resumeSession(capturedBob, true)
    })
    expect(r.session().currentAccount?.did).toBe(capturedBob.did)
    expect(r.stored(capturedBob.did)?.refreshJwt).toBe('bob-refresh-2')
    expect(
      mockPersisted.latest.accounts.find(a => a.did === capturedBob.did)
        ?.refreshJwt,
    ).toBe('bob-refresh-2')
  })

  it('does not refresh the spent token it was handed', async () => {
    const {r, capturedBob} = await rotateBobInPool()
    mockExpired.add('bob-access-1')

    let switched: Promise<void> | undefined
    await act(async () => {
      switched = r.api().resumeSession(capturedBob, true)
      await switched.catch(() => {})
    })
    expect(mockServer.refreshesOf('bob-refresh-1').length).toBe(1)
    await expect(switched).resolves.toBeUndefined()
    expect(r.session().currentAccount?.did).toBe(capturedBob.did)
  })
})
