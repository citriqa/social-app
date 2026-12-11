import {create as createArchiveDB} from '#/storage/archive/db'

/**
 * Interface for async storage compatible with @tanstack/query-async-storage-persister
 */
export interface PersistedQueryStorage {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

function createId(id: string) {
  return `react-query-cache-${id}`
}

/**
 * How many times each storage has been cleared. Storage created before a clear
 * no longer writes: a query client whose account was signed out may still
 * save, e.g. a throttled save the persister scheduled earlier, and would write
 * the cleared cache back.
 */
const clearCounts = new Map<string, number>()

/**
 * Creates an MMKV-based storage adapter for persisting react-query cache on native platforms.
 * Each storage instance uses a separate MMKV store identified by the provided id.
 * MMKV provides synchronous access but we wrap it in Promises for API compatibility.
 *
 * @param id - Unique identifier for this storage instance (used as MMKV store id)
 */
export function createPersistedQueryStorage(id: string): PersistedQueryStorage {
  const store = createArchiveDB({id: createId(id)})
  const clearCount = clearCounts.get(id) ?? 0
  return {
    getItem: async (key: string): Promise<string | null> => {
      return (await store.get(key)) ?? null
    },
    setItem: async (key: string, value: string): Promise<void> => {
      if ((clearCounts.get(id) ?? 0) !== clearCount) {
        return
      }
      await store.set(key, value)
    },
    removeItem: async (key: string): Promise<void> => {
      await store.delete(key)
    },
  }
}

/**
 * Delete everything stored for `id`, and stop storage created for it so far
 * from writing again.
 */
export async function clearPersistedQueryStorage(id: string) {
  clearCounts.set(id, (clearCounts.get(id) ?? 0) + 1)
  const store = createArchiveDB({id: createId(id)})
  await store.clear()
}
