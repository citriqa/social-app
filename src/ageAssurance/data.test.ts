import {type Client} from '@atproto/lex'

import {
  clearAgeAssuranceServerDataForDid,
  getOtherRequiredDataFromCache,
  getServerStateFromCache,
  prefetchAgeAssuranceServerData,
} from '#/ageAssurance/data'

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

beforeEach(() => {
  mockGeolocation = undefined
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
})
