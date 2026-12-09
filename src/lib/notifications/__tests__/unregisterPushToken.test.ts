import {type Client} from '@atproto/lex'
import {describe, expect, it, jest} from '@jest/globals'

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: () => Promise.resolve({granted: true}),
  getDevicePushTokenAsync: () =>
    Promise.resolve({type: 'ios', data: 'device-token'}),
}))
jest.mock('@bsky.app/expo-background-notification-handler', () => ({}))
jest.mock('#/state/session', () => ({}))
jest.mock('#/ageAssurance', () => ({}))
jest.mock('#/analytics', () => ({}))

import {unregisterPushToken} from '../notifications'

function clientFor(handle: string, call: () => Promise<unknown>) {
  return {
    client: {call} as unknown as Client,
    service: 'https://bsky.social',
    handle,
  }
}

describe('unregisterPushToken', () => {
  it('unregisters every account even if one fails', async () => {
    const bob = jest.fn(() => Promise.resolve({}))
    await unregisterPushToken([
      clientFor('alice.test', () => Promise.reject(new Error('offline'))),
      clientFor('bob.test', bob),
    ])
    expect(bob).toHaveBeenCalledTimes(1)
  })
})
