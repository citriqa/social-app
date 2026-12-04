import {beforeEach, describe, expect, it, jest} from '@jest/globals'

import {com} from '#/lexicons'
import {
  SecondaryAccountSignedOutError,
  type SecondarySessionChange,
  SecondarySessionPool,
} from '../secondary-sessions'
import {refreshJwtOf} from '../types'
import {json, makeAccount, makeMockFetch, type MockFetch} from './mock-fetch'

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
jest.mock('../moderation', () => ({
  configureModerationForAccount: () => {},
  configureModerationForGuest: () => {},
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

/*
 * The pool's sessions fetch through `networkAwareFetch`, which captures the
 * global fetch at module load; route it to the per-test mock instead.
 */
let mockFetch: MockFetch
jest.mock('../network', () => ({
  networkAwareFetch: (input: URL | string, init?: RequestInit) =>
    mockFetch(input, init),
}))

function makePool() {
  const onSessionChange =
    jest.fn<(did: string, change: SecondarySessionChange) => void>()
  return {pool: new SecondarySessionPool(onSessionChange), onSessionChange}
}

beforeEach(() => {
  mockFetch = makeMockFetch()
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

  it('rebuilds the session once another session rotated the tokens', async () => {
    const {pool} = makePool()
    const account = makeAccount()

    const first = await pool.getClients(account)
    const second = await pool.getClients({
      ...account,
      refreshJwt: 'refresh-jwt-rotated-elsewhere',
    })

    expect(second.pdsClient).not.toBe(first.pdsClient)
    // The replaced session is disposed rather than left able to refresh.
    await expect(
      first.pdsClient.call(com.atproto.server.getSession),
    ).rejects.toThrow('session disposed')
  })

  it('reports tokens rotated while resuming an expired session', async () => {
    const {pool, onSessionChange} = makePool()

    await pool.getClients(makeAccount({accessJwt: 'access-jwt-expired'}))

    expect(onSessionChange).toHaveBeenCalledWith(makeAccount().did, {
      refreshedAccount: expect.objectContaining({
        accessJwt: 'access-jwt-2',
        refreshJwt: 'refresh-jwt-2',
      }),
    })
  })

  it('reports tokens rotated by a refresh after the session was handed out', async () => {
    const {pool, onSessionChange} = makePool()
    const {pdsClient} = await pool.getClients(makeAccount())
    expect(onSessionChange).not.toHaveBeenCalled()

    let expiredOnce = false
    mockFetch = makeMockFetch({
      'com.atproto.server.getSession': () => {
        if (!expiredOnce) {
          expiredOnce = true
          return json({error: 'ExpiredToken', message: 'Token expired'}, 400)
        }
        return json({did: makeAccount().did, handle: makeAccount().handle})
      },
    })
    await pdsClient.call(com.atproto.server.getSession)

    expect(onSessionChange).toHaveBeenCalledWith(makeAccount().did, {
      refreshedAccount: expect.objectContaining({refreshJwt: 'refresh-jwt-2'}),
    })
  })

  it('refuses signed-out accounts', async () => {
    const {pool} = makePool()

    await expect(
      pool.getClients(makeAccount({refreshJwt: undefined})),
    ).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    await expect(
      pool.getClients(makeAccount({refreshJwt: 'refresh-jwt-expired'})),
    ).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('disposes evicted sessions without revoking them', async () => {
    const {pool} = makePool()
    const {pdsClient} = await pool.getClients(makeAccount())

    pool.evictAllExcept([])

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

    await expect(clients).rejects.toThrow('evicted')
    expect(onSessionChange).not.toHaveBeenCalled()
  })

  it('does not reuse a session being built from older tokens', async () => {
    const {pool} = makePool()

    const [first, second] = await Promise.all([
      pool.getClients(makeAccount()),
      pool.getClients(makeAccount({refreshJwt: 'refresh-jwt-newer'})),
    ])

    expect(second.pdsClient).not.toBe(first.pdsClient)
  })

  it('signs out an account whose session cannot be resumed', async () => {
    const {pool, onSessionChange} = makePool()
    mockFetch = makeMockFetch({
      'com.atproto.server.refreshSession': () =>
        json({error: 'ExpiredToken', message: 'Token has been revoked'}, 400),
    })

    await expect(
      pool.getClients(makeAccount({accessJwt: 'access-jwt-expired'})),
    ).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    expect(onSessionChange).toHaveBeenCalledWith(makeAccount().did, {
      deadRefreshJwt: refreshJwtOf(makeAccount())!,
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

  it('reports an account whose refresh token expired by time', async () => {
    const {pool, onSessionChange} = makePool()

    await expect(
      pool.getClients(makeAccount({refreshJwt: 'refresh-jwt-expired'})),
    ).rejects.toBeInstanceOf(SecondaryAccountSignedOutError)
    expect(onSessionChange).toHaveBeenCalledWith(makeAccount().did, {
      deadRefreshJwt: refreshJwtOf({refreshJwt: 'refresh-jwt-expired'})!,
    })
  })
})
