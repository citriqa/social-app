import {beforeEach, describe, expect, it, jest} from '@jest/globals'

/** Every archive store, by id, kept in memory. */
const mockStores = new Map<string, Map<string, string>>()
jest.mock('#/storage/archive/db', () => ({
  create: ({id}: {id: string}) => {
    let store = mockStores.get(id)
    if (!store) {
      store = new Map()
      mockStores.set(id, store)
    }
    const values = store
    return {
      get: (key: string) => Promise.resolve(values.get(key)),
      set: (key: string, value: string) => {
        values.set(key, value)
        return Promise.resolve()
      },
      delete: (key: string) => {
        values.delete(key)
        return Promise.resolve()
      },
      clear: () => {
        values.clear()
        return Promise.resolve()
      },
    }
  },
}))

import {
  clearPersistedQueryStorage,
  createPersistedQueryStorage,
} from './persisted-query-storage'

beforeEach(() => {
  mockStores.clear()
})

describe('clearPersistedQueryStorage', () => {
  it('keeps a save that was still pending from writing the cache back', async () => {
    const storage = createPersistedQueryStorage('did:plc:alice')
    await storage.setItem('queryClient', 'cached')

    await clearPersistedQueryStorage('did:plc:alice')
    // E.g. the persister's throttled save, scheduled before the sign-out.
    await storage.setItem('queryClient', 'cached')

    await expect(storage.getItem('queryClient')).resolves.toBeNull()
  })

  it('lets storage created after the clear write again', async () => {
    await clearPersistedQueryStorage('did:plc:alice')

    const storage = createPersistedQueryStorage('did:plc:alice')
    await storage.setItem('queryClient', 'cached')

    await expect(storage.getItem('queryClient')).resolves.toBe('cached')
  })

  it('leaves other storage alone', async () => {
    const storage = createPersistedQueryStorage('did:plc:bob')

    await clearPersistedQueryStorage('did:plc:alice')
    await storage.setItem('queryClient', 'cached')

    await expect(storage.getItem('queryClient')).resolves.toBe('cached')
  })
})
