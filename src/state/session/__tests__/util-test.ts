import {type Client} from '@atproto/lex'
import {beforeEach, describe, expect, it, jest} from '@jest/globals'

import {com} from '#/lexicons'
import {type SessionAccount} from '../types'
import {
  json,
  makeAccount,
  makeDidDoc,
  makeMockFetch,
  type MockFetch,
  SERVICE,
} from './mock-fetch'

/*
 * The single-use sessions go through `networkAwareFetch`; route it to the
 * mock fetch the current test installs.
 */
let mockFetch: MockFetch
jest.mock('../network', () => ({
  networkAwareFetch: (...args: Parameters<MockFetch>) => mockFetch(...args),
}))
/*
 * Stands in for unregistering the push token: one authenticated request per
 * account, so the access token it is sent with can be observed.
 */
const mockUnregisterPushToken = jest.fn(async (clients: {client: Client}[]) => {
  for (const {client} of clients) {
    await client.call(com.atproto.server.getSession, {}).catch(() => {})
  }
})
jest.mock('#/lib/notifications/notifications', () => ({
  unregisterPushToken: (clients: {client: Client}[]) =>
    mockUnregisterPushToken(clients),
}))
jest.mock('jwt-decode', () => ({jwtDecode: () => ({})}))
/* A token is expired when its name says so. */
jest.mock('#/lib/jwt', () => ({
  isJwtExpired: (token: string) => token.includes('expired'),
}))

import {signOutOnServer} from '../util'

function callsTo(nsid: string) {
  return mockFetch.mock.calls.filter(([input]) =>
    (input instanceof URL ? input.href : input).endsWith(`/xrpc/${nsid}`),
  )
}

function authorizationOf(call: Parameters<MockFetch>) {
  return new Headers(call[1]?.headers).get('authorization')
}

/** No other session of the account has refreshed. */
const asStored = (account: SessionAccount) => Promise.resolve([account])

beforeEach(() => {
  mockUnregisterPushToken.mockClear()
})

describe('signOutOnServer', () => {
  it('revokes the stored session as it is while its access token is valid', async () => {
    mockFetch = makeMockFetch({
      'com.atproto.server.deleteSession': () => json({}),
    })
    await signOutOnServer(
      [
        makeAccount({refreshJwt: 'alice-refresh-jwt'}),
        /* already signed out: nothing to revoke */
        makeAccount({
          did: 'did:plc:bob',
          handle: 'bob.test',
          refreshJwt: undefined,
          accessJwt: undefined,
        }),
      ],
      asStored,
    )

    expect(callsTo('com.atproto.server.refreshSession')).toEqual([])
    const pushRequests = callsTo('com.atproto.server.getSession')
    expect(pushRequests.map(authorizationOf)).toEqual(['Bearer access-jwt'])
    const deletes = callsTo('com.atproto.server.deleteSession')
    expect(deletes.map(authorizationOf)).toEqual(['Bearer alice-refresh-jwt'])
    expect(new URL(deletes[0][0]).origin).toBe(new URL(SERVICE).origin)
    expect(mockUnregisterPushToken).toHaveBeenCalledTimes(1)
  })

  it('refreshes an expired access token to unregister push, then revokes both tokens', async () => {
    mockFetch = makeMockFetch({
      'com.atproto.server.deleteSession': () => json({}),
    })
    await signOutOnServer(
      [makeAccount({accessJwt: 'access-jwt-expired'})],
      asStored,
    )

    expect(
      callsTo('com.atproto.server.refreshSession').map(authorizationOf),
    ).toEqual(['Bearer refresh-jwt'])
    expect(
      callsTo('com.atproto.server.getSession').map(authorizationOf),
    ).toEqual(['Bearer access-jwt-2'])
    expect(
      callsTo('com.atproto.server.deleteSession').map(authorizationOf),
    ).toEqual(['Bearer refresh-jwt-2', 'Bearer refresh-jwt'])
  })

  it('refreshes an access token the server rejects, then revokes both tokens', async () => {
    let rejected = false
    mockFetch = makeMockFetch({
      'com.atproto.server.getSession': () => {
        if (!rejected) {
          rejected = true
          return json({error: 'ExpiredToken', message: 'Token expired'}, 400)
        }
        return json({did: makeAccount().did, handle: makeAccount().handle})
      },
      'com.atproto.server.deleteSession': () => json({}),
    })
    await signOutOnServer([makeAccount()], asStored)

    // Rejected once, then sent again with the refreshed access token.
    const pushRequests = callsTo('com.atproto.server.getSession')
    expect(pushRequests).toHaveLength(2)
    expect(authorizationOf(pushRequests[1])).toBe('Bearer access-jwt-2')
    expect(
      callsTo('com.atproto.server.deleteSession').map(authorizationOf),
    ).toEqual(['Bearer refresh-jwt-2', 'Bearer refresh-jwt'])
  })

  it('starts from the tokens a refresh still in flight elsewhere rotates to, and revokes the ones it replaced', async () => {
    mockFetch = makeMockFetch({
      'com.atproto.server.deleteSession': () => json({}),
    })
    let finish!: () => void
    const done = signOutOnServer(
      [makeAccount({refreshJwt: 'alice-refresh-jwt'})],
      account =>
        new Promise(resolve => {
          finish = () =>
            resolve([
              account,
              {
                ...account,
                accessJwt: 'alice-access-jwt-2',
                refreshJwt: 'alice-refresh-jwt-2',
              },
            ])
        }),
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mockFetch).not.toHaveBeenCalled()

    finish()
    await done

    expect(callsTo('com.atproto.server.refreshSession')).toEqual([])
    expect(
      callsTo('com.atproto.server.getSession').map(authorizationOf),
    ).toEqual(['Bearer alice-access-jwt-2'])
    expect(
      callsTo('com.atproto.server.deleteSession').map(authorizationOf),
    ).toEqual(['Bearer alice-refresh-jwt-2', 'Bearer alice-refresh-jwt'])
  })

  it('does not unregister push with a session the server answered for another account', async () => {
    mockFetch = makeMockFetch({
      'com.atproto.server.refreshSession': () =>
        json({
          accessJwt: 'mallory-access-jwt',
          refreshJwt: 'mallory-refresh-jwt',
          handle: 'mallory.test',
          did: 'did:plc:mallory',
          emailConfirmed: true,
          didDoc: makeDidDoc(SERVICE, 'did:plc:mallory'),
          active: true,
        }),
      'com.atproto.server.deleteSession': () => json({}),
    })
    await signOutOnServer(
      [makeAccount({accessJwt: 'access-jwt-expired'})],
      asStored,
    )

    expect(callsTo('com.atproto.server.getSession')).toEqual([])
    expect(
      callsTo('com.atproto.server.deleteSession').map(authorizationOf),
    ).toEqual(['Bearer mallory-refresh-jwt', 'Bearer refresh-jwt'])
  })

  it('resolves without revoking when offline', async () => {
    mockFetch = makeMockFetch()
    mockFetch.mockImplementation(() => Promise.reject(new TypeError('offline')))
    await expect(
      signOutOnServer(
        [makeAccount({accessJwt: 'access-jwt-expired'})],
        asStored,
      ),
    ).resolves.toBeUndefined()
  })
})
