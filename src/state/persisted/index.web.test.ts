import {beforeAll, describe, expect, it, jest} from '@jest/globals'

/*
 * A minimal localStorage, and `window` for the storage event handler that
 * `init` installs. The broadcast channel resolves to its stub here.
 */
const store = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
    removeItem: (k: string) => {
      store.delete(k)
    },
  },
  window: globalThis,
})

jest.mock('#/logger', () => ({
  logger: {error() {}, warn() {}, info() {}, debug() {}},
}))

import * as persisted from '#/state/persisted/index.web'
import {
  defaults,
  type PersistedAccount,
  type Schema,
} from '#/state/persisted/schema'

function account(name: string): PersistedAccount {
  return {
    service: 'https://bsky.social/',
    did: `did:plc:${name}`,
    handle: `${name}.test`,
    refreshJwt: `${name}-refresh-1`,
    accessJwt: `${name}-access-1`,
  }
}

const alice = account('alice')
const bob = account('bob')

describe('a no-op write in a tab that has not synced yet', () => {
  beforeAll(async () => {
    const initial: Schema = {
      ...defaults,
      session: {accounts: [alice, bob], currentAccount: alice},
    }
    store.set('BSKY_STORAGE', JSON.stringify(initial))
    await persisted.init()
  })

  it('still notifies listeners of the other tab’s write', async () => {
    const received: Schema['session'][] = []
    persisted.onUpdate('session', v => received.push(v))

    // Another tab removes Bob; its storage event is still queued here.
    const removed: Schema = {
      ...JSON.parse(store.get('BSKY_STORAGE')!),
      session: {accounts: [alice], currentAccount: alice},
    }
    store.set('BSKY_STORAGE', JSON.stringify(removed))

    // This tab writes what storage already holds (e.g. a merged session write).
    await persisted.write('session', {
      accounts: [alice],
      currentAccount: alice,
    })

    // The queued storage event from the other tab now arrives.
    window.onstorage?.call(window, new Event('storage') as StorageEvent)

    // This tab must learn Bob was removed.
    expect(received.map(s => s.accounts.map(a => a.did))).toEqual([
      ['did:plc:alice'],
    ])
  })
})
