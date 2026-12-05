import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'

import {com} from '#/lexicons'
import {type Action, getInitialState, reducer} from '../reducer'
import {RefreshesInFlight} from '../refreshes-in-flight'
import {
  RETIRED_SESSION_LIFETIME_MS,
  SecondaryAccountSignedOutError,
  type SecondarySessionChange,
  SecondarySessionEvictedError,
  SecondarySessionPool,
} from '../secondary-sessions'
import {
  bundleRefreshActivity,
  createSessionBundleFromStoredAccount,
} from '../session-core'
import {refreshJwtOf, type SessionAccount} from '../types'
import {
  json,
  makeAccount,
  makeDidDoc,
  makeMockFetch,
  type MockFetch,
  SERVICE,
  urlsOf,
} from './mock-fetch'

jest.mock('#/state/events', () => ({
  emitNetworkConfirmed: jest.fn(),
  emitNetworkLost: jest.fn(),
}))
jest.mock('#/logger', () => {
  const noopLogger = {
    error: () => {},
    warn: () => {},
    info: () => {},
    log: () => {},
    debug: () => {},
  }
  return {
    logger: noopLogger,
    Logger: {
      create: () => noopLogger,
      Context: new Proxy({}, {get: (_t, key) => String(key)}),
      Level: {},
    },
  }
})

/*
 * Pulled in through session-core; stubbed so this suite does not load
 * GrowthBook, age assurance or the moderation storage layer.
 */
jest.mock('#/analytics', () => ({
  features: {refresh: () => Promise.resolve()},
}))
jest.mock('#/ageAssurance/data', () => ({
  prefetchAgeAssuranceServerData: () => {},
}))
const mockConfigureLabelersForAccount = jest.fn()
jest.mock('../moderation', () => ({
  configureModerationForAccount: () => {},
  configureModerationForGuest: () => {},
  configureLabelersForAccount: (...args: unknown[]) =>
    mockConfigureLabelersForAccount(...args),
}))

/*
 * Tokens are plain strings in these tests; a token is expired when its name
 * says so.
 */
jest.mock('#/lib/jwt', () => ({
  isJwtExpired: (token: string) => token.includes('expired'),
}))
jest.mock('jwt-decode', () => ({
  jwtDecode: () => ({}),
}))

const mockReportSessionFailure = jest.fn()
jest.mock('../diagnostics', () => ({
  ...jest.requireActual<object>('../diagnostics'),
  reportSessionFailure: (...args: unknown[]) =>
    mockReportSessionFailure(...args),
}))

/*
 * The pool's sessions fetch through `networkAwareFetch`, which captures the
 * global fetch at module load; route it to the per-test mock instead.
 */
let mockFetch: MockFetch
jest.mock('../network', () => ({
  networkAwareFetch: (input: URL | string, init?: RequestInit) =>
    mockFetch(input, init),
}))

const pools: SecondarySessionPool[] = []

function makePool() {
  const onSessionChange =
    jest.fn<(did: string, change: SecondarySessionChange) => void>()
  const refreshes = new RefreshesInFlight()
  const pool = new SecondarySessionPool(onSessionChange, refreshes)
  pools.push(pool)
  return {pool, onSessionChange, refreshes}
}

/** A getSession response telling the session its access token has expired. */
function expiredToken() {
  return json({error: 'ExpiredToken', message: 'Token expired'}, 400)
}

/**
 * A pool wired to the session reducer the way the provider wires them: each
 * reported change is dispatched, and the pool is synced after every dispatch.
 */
function makeStore(accounts: SessionAccount[]) {
  let state = getInitialState(accounts)
  const refreshes = new RefreshesInFlight()
  const pool = new SecondarySessionPool(
    (accountDid, change) =>
      dispatch({type: 'received-secondary-session-event', accountDid, change}),
    refreshes,
  )
  pools.push(pool)
  function dispatch(action: Action) {
    state = reducer(state, action)
    pool.sync(state.accounts, state.currentBundleState.did)
  }
  return {
    pool,
    refreshes,
    dispatch,
    stored: (did: string) => state.accounts.find(a => a.did === did),
  }
}

/** A refreshSession response rotating to the given generation of tokens. */
function rotatedTo(generation: number) {
  return json({
    accessJwt: `access-jwt-${generation}`,
    refreshJwt: `refresh-jwt-${generation}`,
    handle: makeAccount().handle,
    did: makeAccount().did,
    active: true,
  })
}

/**
 * A refreshSession response rotating to the given generation, complete enough
 * that the session makes no follow-up getSession request.
 */
function fullyRotatedTo(generation: number, did = makeAccount().did) {
  return json({
    accessJwt: `access-jwt-${generation}`,
    refreshJwt: `refresh-jwt-${generation}`,
    handle: did === makeAccount().did ? makeAccount().handle : 'mallory.test',
    did,
    email: 'alice@example.com',
    emailConfirmed: true,
    didDoc: makeDidDoc(SERVICE, did),
    active: true,
  })
}

/**
 * Answers the first getSession with an expired access token, so the session
 * refreshes, and holds that refresh until `finish` is called.
 */
function refreshHeldUntilFinished(
  response: () => Response = () => fullyRotatedTo(2),
) {
  let finish!: () => void
  let expiredOnce = false
  mockFetch = makeMockFetch({
    'com.atproto.server.getSession': () => {
      if (!expiredOnce) {
        expiredOnce = true
        return expiredToken()
      }
      return json({did: makeAccount().did, handle: makeAccount().handle})
    },
    'com.atproto.server.refreshSession': () =>
      new Promise(resolve => {
        finish = () => resolve(response())
      }),
  })
  return {finish: () => finish()}
}

/** Let deferred reports run. */
function flushMicrotasks() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function refreshRequests() {
  return urlsOf(mockFetch).filter(url =>
    url.endsWith('/com.atproto.server.refreshSession'),
  )
}

beforeEach(() => {
  mockFetch = makeMockFetch()
  mockConfigureLabelersForAccount.mockClear()
  mockReportSessionFailure.mockClear()
})

afterEach(() => {
  // Clears the timers of retired sessions.
  for (const pool of pools.splice(0)) {
    pool.evictAll()
  }
})

describe('SecondarySessionPool', () => {
  it('reuses the session while the stored tokens match', async () => {
    const {pool} = makePool()
    const account = makeAccount()

    const first = await pool.getClients(account)
    const second = await pool.getClients(account)

    expect(second.pdsClient).toBe(first.pdsClient)
    expect(second.appviewClient).toBe(first.appviewClient)
  })

  it('sends the account’s own labeler subscriptions', async () => {
    const {pool} = makePool()

    const clients = await pool.getClients(makeAccount())

    expect(mockConfigureLabelersForAccount).toHaveBeenCalledWith(
      expect.objectContaining({appviewClient: clients.appviewClient}),
      makeAccount().did,
    )
  })

  it('rebuilds the session once another session rotated the tokens', async () => {
    const {pool} = makePool()
    const account = makeAccount()

    const first = await pool.getClients(account)
    const second = await pool.getClients({
      ...account,
      refreshJwt: 'refresh-jwt-rotated-elsewhere',
    })

    expect(second.pdsClient).not.toBe(first.pdsClient)
  })

  describe('a session whose tokens were replaced', () => {
    async function replacedSession() {
      const {pool, onSessionChange} = makePool()
      const account = makeAccount()
      const first = await pool.getClients(account)
      await pool.getClients({
        ...account,
        refreshJwt: 'refresh-jwt-rotated-elsewhere',
      })
      mockFetch.mockClear()
      return {pool, onSessionChange, first}
    }

    it('still serves requests made through clients already handed out', async () => {
      const {first} = await replacedSession()

      await expect(
        first.pdsClient.call(com.atproto.server.getSession),
      ).resolves.toMatchObject({did: makeAccount().did})
    })

    it('no longer refreshes or reports its tokens', async () => {
      const {first, onSessionChange} = await replacedSession()
      mockFetch = makeMockFetch({
        'com.atproto.server.getSession': () => expiredToken(),
      })

      await expect(
        first.pdsClient.call(com.atproto.server.getSession),
      ).rejects.toThrow()

      expect(refreshRequests()).toEqual([])
      expect(onSessionChange).not.toHaveBeenCalled()
    })

    it('is disposed once its lifetime has passed', async () => {
      jest.useFakeTimers()
      try {
        const {first} = await replacedSession()

        jest.advanceTimersByTime(RETIRED_SESSION_LIFETIME_MS - 1)
        await expect(
          first.pdsClient.call(com.atproto.server.getSession),
        ).resolves.toMatchObject({did: makeAccount().did})
        jest.advanceTimersByTime(1)

        await expect(
          first.pdsClient.call(com.atproto.server.getSession),
        ).rejects.toThrow('session disposed')
      } finally {
        jest.useRealTimers()
      }
    })

    it('is disposed at once when its account signs out', async () => {
      const {pool, first} = await replacedSession()

      pool.sync([makeAccount({refreshJwt: undefined})], undefined)

      await expect(
        first.pdsClient.call(com.atproto.server.getSession),
      ).rejects.toThrow('session disposed')
    })
  })

  it('reports tokens rotated while resuming an expired session', async () => {
    const {pool, onSessionChange} = makePool()
    const account = makeAccount({accessJwt: 'access-jwt-expired'})

    await pool.getClients(account)

    expect(onSessionChange).toHaveBeenCalledWith(account.did, {
      type: 'updated',
      previousRefreshJwt: refreshJwtOf(account)!,
      account: expect.objectContaining({
        accessJwt: 'access-jwt-2',
        refreshJwt: 'refresh-jwt-2',
      }),
    })
  })

  it('reports tokens rotated by a refresh after the session was handed out', async () => {
    const {pool, onSessionChange} = makePool()
    const account = makeAccount()
    const {pdsClient} = await pool.getClients(account)
    expect(onSessionChange).not.toHaveBeenCalled()

    let expiredOnce = false
    mockFetch = makeMockFetch({
      'com.atproto.server.getSession': () => {
        if (!expiredOnce) {
          expiredOnce = true
          return json({error: 'ExpiredToken', message: 'Token expired'}, 400)
        }
        return json({did: account.did, handle: account.handle})
      },
    })
    await pdsClient.call(com.atproto.server.getSession)

    expect(onSessionChange).toHaveBeenCalledWith(account.did, {
      type: 'updated',
      previousRefreshJwt: refreshJwtOf(account)!,
      account: expect.objectContaining({refreshJwt: 'refresh-jwt-2'}),
    })
  })

  /*
   * These errors are logged, so the account they are about is carried on `did`
   * and never in the message.
   */
  it.each([
    ['SecondaryAccountSignedOutError', SecondaryAccountSignedOutError],
    ['SecondarySessionEvictedError', SecondarySessionEvictedError],
  ])('keeps the account out of the message of %s', (_, ErrorClass) => {
    const did = makeAccount().did

    const error = new ErrorClass(did)

    expect(error.did).toBe(did)
    expect(error.message).not.toContain(did)
    expect(error.message).not.toContain(did.split(':').pop())
    expect(String(error)).not.toContain(did)
  })

  it('refuses a signed-out account without a request', async () => {
    const {pool, onSessionChange} = makePool()

    await expect(
      pool.getClients(makeAccount({refreshJwt: undefined})),
    ).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(onSessionChange).not.toHaveBeenCalled()
  })

  it('leaves the server to judge a refresh token the device clock calls expired', async () => {
    const {pool, onSessionChange} = makePool()
    const account = makeAccount({
      accessJwt: 'access-jwt-expired',
      refreshJwt: 'refresh-jwt-expired',
    })

    await pool.getClients(account)

    // The server accepted it, so the account stays signed in.
    expect(onSessionChange).toHaveBeenCalledWith(
      account.did,
      expect.objectContaining({type: 'updated'}),
    )
  })

  it('disposes evicted sessions without revoking them', async () => {
    const {pool} = makePool()
    const {pdsClient} = await pool.getClients(makeAccount())

    pool.evictAll()

    await expect(pdsClient.call(com.atproto.server.getSession)).rejects.toThrow(
      'session disposed',
    )
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('discards a session whose account was evicted while it resumed', async () => {
    const {pool, onSessionChange} = makePool()
    let finishRefresh!: () => void
    mockFetch = makeMockFetch({
      'com.atproto.server.refreshSession': () =>
        new Promise(resolve => {
          finishRefresh = () =>
            resolve(
              json({
                accessJwt: 'access-jwt-2',
                refreshJwt: 'refresh-jwt-2',
                handle: makeAccount().handle,
                did: makeAccount().did,
                active: true,
              }),
            )
        }),
    })

    const clients = pool.getClients(
      makeAccount({accessJwt: 'access-jwt-expired'}),
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    pool.evict(makeAccount().did)
    finishRefresh()

    await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
    // Callers that give up treat it as an expected condition.
    await expect(clients).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    /*
     * The resume's refresh spent the stored token all the same; its result is
     * offered for the owner to keep while that token is still stored.
     */
    expect(onSessionChange.mock.calls).toEqual([
      [
        makeAccount().did,
        expect.objectContaining({
          type: 'rotated-in-flight',
          previousRefreshJwt: 'refresh-jwt',
          account: expect.objectContaining({refreshJwt: 'refresh-jwt-2'}),
        }),
      ],
    ])
  })

  it('does not report a session rejected after its account was evicted', async () => {
    const {pool, onSessionChange} = makePool()
    let rejectRefresh!: () => void
    mockFetch = makeMockFetch({
      'com.atproto.server.refreshSession': () =>
        new Promise(resolve => {
          rejectRefresh = () =>
            resolve(json({error: 'ExpiredToken', message: 'Revoked'}, 400))
        }),
    })

    const clients = pool.getClients(
      makeAccount({accessJwt: 'access-jwt-expired'}),
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    pool.evict(makeAccount().did)
    rejectRefresh()

    await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
    expect(onSessionChange).not.toHaveBeenCalled()
  })

  describe('kept in step with the stored account', () => {
    it('stores every rotation after the stored account stepped back to an older token of the session', async () => {
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const {pool, dispatch, stored} = makeStore([account])

      // The session rotates refresh-jwt to refresh-jwt-2 as it resumes.
      const {pdsClient} = await pool.getClients(account)
      expect(stored(account.did)?.refreshJwt).toBe('refresh-jwt-2')

      // Another tab, which had not heard of that, persists every account.
      dispatch({
        type: 'synced-accounts',
        syncedAccounts: [account],
        syncedCurrentDid: undefined,
      })
      await flushMicrotasks()
      expect(stored(account.did)?.refreshJwt).toBe('refresh-jwt-2')

      // The session's next rotation is stored too.
      let expiredOnce = false
      mockFetch = makeMockFetch({
        'com.atproto.server.getSession': () => {
          if (!expiredOnce) {
            expiredOnce = true
            return expiredToken()
          }
          return json({did: account.did, handle: account.handle})
        },
        'com.atproto.server.refreshSession': () => rotatedTo(3),
      })
      await pdsClient.call(com.atproto.server.getSession)

      expect(stored(account.did)?.refreshJwt).toBe('refresh-jwt-3')
      expect(stored(account.did)?.accessJwt).toBe('access-jwt-3')
    })
  })

  describe('another session of the account refreshing', () => {
    /**
     * Track a session of the account, as the live bundle it was current with
     * until just now, and start a refresh of it that is held until finished.
     */
    async function refreshElsewhere(refreshes: RefreshesInFlight) {
      const refresh = refreshHeldUntilFinished()
      const live = createSessionBundleFromStoredAccount(
        makeAccount(),
        jest.fn(),
      )!
      refreshes.track(makeAccount().did, bundleRefreshActivity(live.bundle)!)
      void live.bundle.session.refresh().catch(() => {})
      await flushMicrotasks()
      expect(refreshRequests()).toHaveLength(1)
      return refresh
    }

    it('builds a session without waiting for that refresh to be answered', async () => {
      const {pool, refreshes} = makePool()
      const account = makeAccount()
      const refresh = await refreshElsewhere(refreshes)

      await expect(pool.getClients(account)).resolves.toMatchObject({
        did: account.did,
      })
      refresh.finish()
    })

    it('defers to the tokens that refresh rotated to once it is answered', async () => {
      const {pool, refreshes} = makePool()
      // The stored access token has expired by the time the pool is asked.
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const refresh = await refreshElsewhere(refreshes)
      refresh.finish()
      await flushMicrotasks()

      // The stored token is spent; the caller retries from the stored account.
      await expect(pool.getClients(account)).rejects.toBeInstanceOf(
        SecondarySessionEvictedError,
      )
      expect(refreshRequests()).toHaveLength(1)
    })

    it('builds a session without waiting for one of its own that was retired with a refresh in flight', async () => {
      const {pool} = makePool()
      const account = makeAccount()
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished()
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()
      expect(refreshRequests()).toHaveLength(1)

      // Tokens stored from elsewhere retire it.
      await expect(
        pool.getClients(makeAccount({refreshJwt: 'refresh-jwt-other'})),
      ).resolves.toMatchObject({did: account.did})

      refresh.finish()
      await request.catch(() => {})
    })
  })

  describe('handOff', () => {
    it('retires the account’s session, leaving its clients usable', async () => {
      const {pool, onSessionChange} = makePool()
      const {pdsClient} = await pool.getClients(makeAccount())

      pool.handOff(makeAccount().did)
      mockFetch = makeMockFetch({
        'com.atproto.server.getSession': () => expiredToken(),
      })
      await expect(
        pdsClient.call(com.atproto.server.getSession),
      ).rejects.toThrow()

      expect(refreshRequests()).toEqual([])
      expect(onSessionChange).not.toHaveBeenCalled()
      mockFetch = makeMockFetch()
      await expect(
        pdsClient.call(com.atproto.server.getSession),
      ).resolves.toMatchObject({did: makeAccount().did})
    })

    it('builds no session for the account until the hand-off ends', async () => {
      const {pool} = makePool()
      const endHandOff = pool.handOff(makeAccount().did)

      let settled = false
      const clients = pool.getClients(makeAccount()).finally(() => {
        settled = true
      })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(settled).toBe(false)

      endHandOff()

      await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
      expect(mockFetch).not.toHaveBeenCalled()
      // Once it has ended, the account is the pool's again.
      await expect(pool.getClients(makeAccount())).resolves.toMatchObject({
        did: makeAccount().did,
      })
    })

    it('waits for every overlapping hand-off of the account', async () => {
      const {pool} = makePool()
      const endFirst = pool.handOff(makeAccount().did)
      const endSecond = pool.handOff(makeAccount().did)

      let settled = false
      const clients = pool.getClients(makeAccount()).catch(() => {
        settled = true
      })
      endFirst()
      endFirst()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(settled).toBe(false)

      endSecond()
      await clients
      expect(settled).toBe(true)
    })

    it('discards a session being built when the hand-off begins', async () => {
      const {pool, onSessionChange} = makePool()
      let finishRefresh!: () => void
      mockFetch = makeMockFetch({
        'com.atproto.server.refreshSession': () =>
          new Promise(resolve => {
            finishRefresh = () =>
              resolve(
                json({
                  accessJwt: 'access-jwt-2',
                  refreshJwt: 'refresh-jwt-2',
                  handle: makeAccount().handle,
                  did: makeAccount().did,
                  active: true,
                }),
              )
          }),
      })

      const clients = pool.getClients(
        makeAccount({accessJwt: 'access-jwt-expired'}),
      )
      await new Promise(resolve => setTimeout(resolve, 0))
      pool.handOff(makeAccount().did)
      finishRefresh()

      await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
      expect(onSessionChange.mock.calls).toEqual([
        [
          makeAccount().did,
          expect.objectContaining({
            type: 'rotated-in-flight',
            previousRefreshJwt: 'refresh-jwt',
          }),
        ],
      ])
    })
  })

  it('does not reuse a session being built from older tokens', async () => {
    const {pool} = makePool()

    const [first, second] = await Promise.all([
      pool.getClients(makeAccount()),
      pool.getClients(makeAccount({refreshJwt: 'refresh-jwt-newer'})),
    ])

    expect(second.pdsClient).not.toBe(first.pdsClient)
  })

  it('reports the rejected token of a session that cannot be resumed', async () => {
    const {pool, onSessionChange} = makePool()
    mockFetch = makeMockFetch({
      'com.atproto.server.refreshSession': () =>
        json({error: 'ExpiredToken', message: 'Token has been revoked'}, 400),
    })
    const account = makeAccount({accessJwt: 'access-jwt-expired'})

    await expect(pool.getClients(account)).rejects.toBeInstanceOf(
      SecondaryAccountSignedOutError,
    )
    expect(onSessionChange).toHaveBeenCalledWith(account.did, {
      type: 'expired',
      refreshJwt: refreshJwtOf(account)!,
    })
  })

  it('reports a running session whose token is rejected, for the owner to send its diagnostic', async () => {
    const {pool, onSessionChange} = makePool()
    const account = makeAccount()
    const {pdsClient} = await pool.getClients(account)
    const refresh = refreshHeldUntilFinished(() =>
      json({error: 'ExpiredToken', message: 'Token has been revoked'}, 400),
    )
    const request = pdsClient.call(com.atproto.server.getSession)
    await flushMicrotasks()
    refresh.finish()
    await request.catch(() => {})

    expect(onSessionChange).toHaveBeenCalledWith(account.did, {
      type: 'expired',
      refreshJwt: refreshJwtOf(account)!,
      reportFailure: expect.any(Function),
    })
    expect(mockReportSessionFailure).not.toHaveBeenCalled()
    const [, change] = onSessionChange.mock.calls[0]
    if (change.type !== 'expired') throw new Error('expected an expiry')
    change.reportFailure?.({phase: 'active', matchesCurrentSnapshot: true})
    expect(mockReportSessionFailure).toHaveBeenCalledWith(expect.anything(), {
      phase: 'active',
      matchesCurrentSnapshot: true,
    })
  })

  it('reuses the session for a caller holding a token it already rotated', async () => {
    const {pool, onSessionChange} = makePool()
    const stale = makeAccount({accessJwt: 'access-jwt-expired'})

    // Resuming rotates refresh-jwt to refresh-jwt-2.
    const first = await pool.getClients(stale)
    expect(onSessionChange).toHaveBeenCalledTimes(1)
    // A caller that read the account before that rotation reached the store.
    const second = await pool.getClients(stale)

    expect(second.pdsClient).toBe(first.pdsClient)
    expect(onSessionChange).toHaveBeenCalledTimes(1)
  })

  describe('a refresh in flight when its session stops being used', () => {
    it('is reported once a retired session’s refresh lands', async () => {
      const {pool, onSessionChange} = makePool()
      const account = makeAccount()
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished()
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()
      expect(refreshRequests()).toHaveLength(1)

      // Another tab replaced the stored tokens, so the session is retired.
      pool.sync(
        [{...account, refreshJwt: 'refresh-jwt-rotated-elsewhere'}],
        undefined,
      )
      refresh.finish()
      await request

      expect(onSessionChange.mock.calls).toEqual([
        [
          account.did,
          {
            type: 'rotated-in-flight',
            previousRefreshJwt: refreshJwtOf(account)!,
            account: expect.objectContaining({refreshJwt: 'refresh-jwt-2'}),
          },
        ],
      ])
    })

    it('is stored for a session retired by a hand-off that came to nothing', async () => {
      const account = makeAccount()
      const {pool, stored} = makeStore([account])
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished()
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()

      // A switch to the account starts and is then abandoned.
      pool.handOff(account.did)()
      refresh.finish()
      await request

      expect(stored(account.did)?.refreshJwt).toBe('refresh-jwt-2')
    })

    it('is stored for a session discarded while it resumed', async () => {
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const {pool, stored} = makeStore([account])
      const refresh = refreshHeldUntilFinished()
      const clients = pool.getClients(account)
      await flushMicrotasks()

      pool.handOff(account.did)()
      refresh.finish()

      await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
      expect(stored(account.did)?.refreshJwt).toBe('refresh-jwt-2')
    })

    it('is not stored once the account was signed out', async () => {
      const account = makeAccount()
      const {pool, dispatch, stored} = makeStore([account])
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished()
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()

      dispatch({type: 'removed-account', accountDid: account.did})
      refresh.finish()
      await request.catch(() => {})

      expect(stored(account.did)).toBeUndefined()
    })
  })

  describe('a refresh answered with another account’s session', () => {
    const MALLORY = 'did:plc:mallory'

    it('signs the account out instead of adopting it, and reports it', async () => {
      const account = makeAccount()
      const {pool, stored} = makeStore([account])
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished(() => fullyRotatedTo(2, MALLORY))
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()
      refresh.finish()
      await request.catch(() => {})

      expect(stored(account.did)).toMatchObject({
        did: account.did,
        handle: account.handle,
        refreshJwt: undefined,
        accessJwt: undefined,
      })
      expect(stored(MALLORY)).toBeUndefined()
      expect(mockReportSessionFailure).toHaveBeenCalledTimes(1)
      expect(mockReportSessionFailure).toHaveBeenCalledWith(expect.anything(), {
        phase: 'active',
        reason: 'did-mismatch',
      })
      // The session holding the foreign tokens is gone.
      await expect(
        pdsClient.call(com.atproto.server.getSession),
      ).rejects.toThrow('session disposed')
    })

    it('signs the account out when its resume is answered so', async () => {
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const {pool, stored} = makeStore([account])
      mockFetch = makeMockFetch({
        'com.atproto.server.refreshSession': () => fullyRotatedTo(2, MALLORY),
      })

      await expect(pool.getClients(account)).rejects.toBeInstanceOf(
        SecondaryAccountSignedOutError,
      )

      expect(stored(account.did)).toMatchObject({
        did: account.did,
        refreshJwt: undefined,
      })
      expect(stored(MALLORY)).toBeUndefined()
      expect(mockReportSessionFailure).toHaveBeenCalledWith(expect.anything(), {
        phase: 'initialization',
        reason: 'did-mismatch',
      })
    })

    it('does not store it from a retired session', async () => {
      const account = makeAccount()
      const {pool, stored} = makeStore([account])
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished(() => fullyRotatedTo(2, MALLORY))
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()

      pool.handOff(account.did)()
      refresh.finish()
      await request.catch(() => {})

      expect(stored(account.did)?.refreshJwt).toBe(account.refreshJwt)
      expect(stored(MALLORY)).toBeUndefined()
    })
  })

  describe('its sessions, as tracked for other sessions of the account', () => {
    /** The newest of the account's token generations. */
    async function newestGeneration(
      refreshes: RefreshesInFlight,
      account: SessionAccount,
    ) {
      const generations = await refreshes.generations(account)
      return generations[generations.length - 1]
    }

    it('returns the stored account when none of its sessions is refreshing', async () => {
      const {pool, refreshes} = makePool()
      const account = makeAccount()
      await pool.getClients(account)

      await expect(newestGeneration(refreshes, account)).resolves.toEqual(
        account,
      )
    })

    it('waits for a refresh in flight, and returns the tokens it rotated to', async () => {
      const account = makeAccount()
      const {pool, dispatch, refreshes} = makeStore([account])
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished()
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()

      const settled = newestGeneration(refreshes, account)
      // Signing out disposes the session, but its refresh is already sent.
      dispatch({type: 'removed-account', accountDid: account.did})
      let done = false
      void settled.finally(() => {
        done = true
      })
      await flushMicrotasks()
      expect(done).toBe(false)

      refresh.finish()
      await request.catch(() => {})
      await expect(settled).resolves.toMatchObject({
        did: account.did,
        accessJwt: 'access-jwt-2',
        refreshJwt: 'refresh-jwt-2',
      })
      expect(refreshRequests()).toHaveLength(1)
    })

    it('waits for a session being built', async () => {
      const {pool, refreshes} = makePool()
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const refresh = refreshHeldUntilFinished()
      const clients = pool.getClients(account)
      await flushMicrotasks()

      const settled = newestGeneration(refreshes, account)
      pool.evict(account.did)
      refresh.finish()

      await expect(clients).rejects.toBeInstanceOf(
        SecondaryAccountSignedOutError,
      )
      await expect(settled).resolves.toMatchObject({
        refreshJwt: 'refresh-jwt-2',
      })
    })

    it('waits for a session discarded while it was being built', async () => {
      const {pool, refreshes} = makePool()
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const refresh = refreshHeldUntilFinished()
      const clients = pool.getClients(account)
      await flushMicrotasks()
      // A switch to the account that came to nothing discards the session.
      pool.handOff(account.did)()

      const settled = newestGeneration(refreshes, account)
      refresh.finish()

      await expect(clients).rejects.toBeInstanceOf(SecondarySessionEvictedError)
      await expect(settled).resolves.toMatchObject({
        refreshJwt: 'refresh-jwt-2',
      })
    })

    it('ignores a rotation to another account', async () => {
      const {pool, refreshes} = makePool()
      const account = makeAccount()
      const {pdsClient} = await pool.getClients(account)
      const refresh = refreshHeldUntilFinished(() =>
        fullyRotatedTo(2, 'did:plc:mallory'),
      )
      const request = pdsClient.call(com.atproto.server.getSession)
      await flushMicrotasks()

      const settled = newestGeneration(refreshes, account)
      refresh.finish()
      await request.catch(() => {})

      await expect(settled).resolves.toEqual(account)
    })
  })

  describe('sync', () => {
    it('reports the session’s tokens again when its account is stored with a token it rotated', async () => {
      const {pool, onSessionChange} = makePool()
      const stale = makeAccount({accessJwt: 'access-jwt-expired'})
      const first = await pool.getClients(stale)
      expect(onSessionChange).toHaveBeenCalledTimes(1)
      const [, rotation] = onSessionChange.mock.calls[0]
      if (rotation.type !== 'updated') throw new Error('expected an update')

      pool.sync([stale], undefined)
      // Not from within the store change that triggered it.
      expect(onSessionChange).toHaveBeenCalledTimes(1)
      await flushMicrotasks()

      expect(onSessionChange).toHaveBeenCalledTimes(2)
      expect(onSessionChange).toHaveBeenLastCalledWith(stale.did, {
        type: 'updated',
        previousRefreshJwt: refreshJwtOf(stale)!,
        account: rotation.account,
      })
      expect((await pool.getClients(stale)).pdsClient).toBe(first.pdsClient)
    })

    it('does not report the session’s tokens again once it was retired', async () => {
      const {pool, onSessionChange} = makePool()
      const stale = makeAccount({accessJwt: 'access-jwt-expired'})
      await pool.getClients(stale)

      pool.sync([stale], undefined)
      pool.handOff(stale.did)
      await flushMicrotasks()

      expect(onSessionChange).toHaveBeenCalledTimes(1)
    })

    it('keeps a session holding the stored token', async () => {
      const {pool} = makePool()
      const account = makeAccount()
      const first = await pool.getClients(account)

      pool.sync([account], undefined)

      expect((await pool.getClients(account)).pdsClient).toBe(first.pdsClient)
    })

    it('keeps a session whose own rotation was stored', async () => {
      const {pool, onSessionChange} = makePool()
      const account = makeAccount({accessJwt: 'access-jwt-expired'})
      const first = await pool.getClients(account)
      const [, change] = onSessionChange.mock.calls[0]
      if (change.type !== 'updated') throw new Error('expected an update')

      pool.sync([change.account], undefined)

      expect((await pool.getClients(change.account)).pdsClient).toBe(
        first.pdsClient,
      )
    })

    it.each([
      ['removed', []],
      ['signed out', [makeAccount({refreshJwt: undefined})]],
    ])(
      'disposes the session of an account %s, at once',
      async (_, accounts) => {
        const {pool} = makePool()
        const {pdsClient} = await pool.getClients(makeAccount())

        pool.sync(accounts, undefined)

        await expect(
          pdsClient.call(com.atproto.server.getSession),
        ).rejects.toThrow('session disposed')
      },
    )

    it.each([
      ['that became current', [makeAccount()], makeAccount().did],
      [
        'holding a token stored from elsewhere',
        [makeAccount({refreshJwt: 'refresh-jwt-from-another-tab'})],
        undefined,
      ],
    ])(
      'retires the session of an account %s',
      async (_, accounts, currentDid) => {
        const {pool, onSessionChange} = makePool()
        const account = makeAccount()
        const first = await pool.getClients(account)

        pool.sync(accounts, currentDid)

        // Its clients still work with its access token...
        await expect(
          first.pdsClient.call(com.atproto.server.getSession),
        ).resolves.toMatchObject({did: account.did})
        // ...but it no longer refreshes.
        mockFetch = makeMockFetch({
          'com.atproto.server.getSession': () => expiredToken(),
        })
        await expect(
          first.pdsClient.call(com.atproto.server.getSession),
        ).rejects.toThrow()
        expect(refreshRequests()).toEqual([])
        expect(onSessionChange).not.toHaveBeenCalled()
        // A caller with the old tokens gets a new session, not the retired one.
        mockFetch = makeMockFetch()
        const second = await pool.getClients(account)
        expect(second.pdsClient).not.toBe(first.pdsClient)
      },
    )
  })
})
