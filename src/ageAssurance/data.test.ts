import {type Client} from '@atproto/lex'

import {
  clearAgeAssuranceServerDataForDid,
  fetchAgeAssuranceServerDataForAccount,
  getOtherRequiredDataFromCache,
  getServerStateFromCache,
  prefetchAgeAssuranceServerData,
} from '#/ageAssurance/data'

const BOB = 'did:plc:bob'

jest.mock('#/lib/persisted-query-storage', () => ({
  createPersistedQueryStorage: () => ({
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve(),
  }),
}))
jest.mock('#/state/session', () => ({}))
jest.mock('#/state/session/clients', () => ({}))
jest.mock('#/state/birthdate', () => ({
  hasSnoozedBirthdateUpdateForDid: () => true,
  snoozeBirthdateUpdateAllowedForDid: () => {},
}))
jest.mock('#/state/queries/messages/actor-declaration', () => ({
  fetchActorDeclarationRecord: () => Promise.resolve(undefined),
}))
jest.mock('#/ageAssurance/logger', () => ({
  logger: {debug: jest.fn(), warn: jest.fn(), error: jest.fn()},
}))
jest.mock('#/geolocation', () => ({}))
// Without a geolocation, the server state is not fetched.
let mockGeolocation: {countryCode: string} | undefined
jest.mock('#/storage', () => ({device: {get: () => mockGeolocation}}))

function client(did: string, call: jest.Mock) {
  return {did, assertDid: did, call} as unknown as Client
}

function clients(birthDate: string, did = BOB) {
  return {
    appviewClient: client(did, jest.fn()),
    accountClient: client(
      did,
      jest.fn().mockResolvedValue({birthDate: new Date(birthDate)}),
    ),
  }
}

function failingClients(did: string) {
  const call = () => jest.fn().mockRejectedValue(new Error('Bad request'))
  return {
    appviewClient: client(did, call()),
    accountClient: client(did, call()),
  }
}

beforeEach(() => {
  mockGeolocation = undefined
})

describe('fetchAgeAssuranceServerDataForAccount', () => {
  it('fetches the account’s birthdate afresh over a cached one', async () => {
    await prefetchAgeAssuranceServerData(clients('2000-01-01'))
    expect(getOtherRequiredDataFromCache({did: BOB})?.birthdate).toBe(
      new Date('2000-01-01').toISOString(),
    )

    // A prefetch keeps what is cached.
    await prefetchAgeAssuranceServerData(clients('2012-01-01'))
    expect(getOtherRequiredDataFromCache({did: BOB})?.birthdate).toBe(
      new Date('2000-01-01').toISOString(),
    )

    const fresh = clients('2012-01-01')
    await fetchAgeAssuranceServerDataForAccount(fresh)
    expect(fresh.accountClient.call).toHaveBeenCalled()
    expect(getOtherRequiredDataFromCache({did: BOB})?.birthdate).toBe(
      new Date('2012-01-01').toISOString(),
    )
  })

  it('reports a failed fetch with nothing cached as failed', async () => {
    await expect(
      fetchAgeAssuranceServerDataForAccount(failingClients('did:plc:carol')),
    ).resolves.toMatchObject({
      state: undefined,
      metadata: {accountCreatedAt: undefined, birthdate: undefined},
      otherRequiredDataStatus: 'error',
    })
  })

  it('keeps what is cached when a fetch fails, as for the current account', async () => {
    const DAVE = 'did:plc:dave'
    const serverState = {
      state: {status: 'assured', access: 'full'},
      metadata: {},
    }
    mockGeolocation = {countryCode: 'AA'}
    const cached = clients('2000-01-01', DAVE)
    jest.mocked(cached.appviewClient.call).mockResolvedValue(serverState)
    await prefetchAgeAssuranceServerData(cached)

    await expect(
      fetchAgeAssuranceServerDataForAccount(failingClients(DAVE)),
    ).resolves.toMatchObject({
      state: serverState.state,
      metadata: {birthdate: new Date('2000-01-01').toISOString()},
      otherRequiredDataStatus: 'success',
    })
  })
})

describe('clearAgeAssuranceServerDataForDid', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>(r => {
      resolve = r
    })
    return {promise, resolve}
  }

  it('is not undone by a prefetch in flight when the account signs out', async () => {
    const FRANK = 'did:plc:frank'
    mockGeolocation = {countryCode: 'US'}
    const serverState = deferred<unknown>()
    const inFlight = prefetchAgeAssuranceServerData({
      appviewClient: client(
        FRANK,
        jest.fn(() => serverState.promise),
      ),
      accountClient: client(
        FRANK,
        jest.fn().mockResolvedValue({birthDate: new Date('2000-01-01')}),
      ),
    })
    // Let the server state fetch start.
    await new Promise(r => setTimeout(r, 0))

    clearAgeAssuranceServerDataForDid({did: FRANK})
    serverState.resolve({
      state: {status: 'assured', access: 'full'},
      metadata: {accountCreatedAt: '2020-01-01T00:00:00.000Z'},
    })
    await inFlight

    expect(getServerStateFromCache({did: FRANK})).toBeUndefined()
  })

  it('stops a prefetch of other required data still waiting for the cache', async () => {
    const GRACE = 'did:plc:grace'
    const accountClient = client(
      GRACE,
      jest.fn().mockResolvedValue({birthDate: new Date('2000-01-01')}),
    )
    const inFlight = prefetchAgeAssuranceServerData({
      appviewClient: client(GRACE, jest.fn()),
      accountClient,
    })

    clearAgeAssuranceServerDataForDid({did: GRACE})
    await inFlight

    expect(accountClient.call).not.toHaveBeenCalled()
    expect(getOtherRequiredDataFromCache({did: GRACE})).toBeUndefined()
  })

  it('is not undone by a fetch in flight when the account is removed', async () => {
    const ERIN = 'did:plc:erin'
    mockGeolocation = {countryCode: 'US'}
    const serverState = deferred<unknown>()
    const prefs = deferred<unknown>()
    const inFlight = fetchAgeAssuranceServerDataForAccount({
      appviewClient: client(
        ERIN,
        jest.fn(() => serverState.promise),
      ),
      accountClient: client(
        ERIN,
        jest.fn(() => prefs.promise),
      ),
    })
    // Let the fetches start.
    await new Promise(r => setTimeout(r, 0))

    clearAgeAssuranceServerDataForDid({did: ERIN})
    serverState.resolve({
      state: {status: 'assured', access: 'full'},
      metadata: {accountCreatedAt: '2020-01-01T00:00:00.000Z'},
    })
    prefs.resolve({birthDate: new Date('2000-01-01')})
    await inFlight

    expect(getServerStateFromCache({did: ERIN})).toBeUndefined()
    expect(getOtherRequiredDataFromCache({did: ERIN})).toBeUndefined()
  })
})
