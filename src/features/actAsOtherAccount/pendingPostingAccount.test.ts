import {type DidString} from '@atproto/syntax'
import {act, renderHook} from '@testing-library/react-native'

import {usePendingPostingAccount} from './pendingPostingAccount'

const BOB = {did: 'did:plc:bob' as DidString, handle: 'bob.test'}

function deferred() {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

describe('usePendingPostingAccount', () => {
  it('names the account while its checks run, and not once they pass', async () => {
    const {result} = renderHook(() => usePendingPostingAccount())
    const check = deferred()
    let done!: Promise<void>
    act(() => {
      done = result.current.whilePending(BOB, () => check.promise)
    })
    expect(result.current.pending).toEqual(BOB)

    await act(async () => {
      check.resolve()
      await done
    })
    expect(result.current.pending).toBeUndefined()
  })

  it('stops naming the account once its checks fail', async () => {
    const {result} = renderHook(() => usePendingPostingAccount())
    const check = deferred()
    let done!: Promise<void>
    act(() => {
      done = result.current.whilePending(BOB, () => check.promise)
    })
    expect(result.current.pending).toEqual(BOB)

    await act(async () => {
      check.reject(new Error('offline'))
      await expect(done).rejects.toThrow('offline')
    })
    expect(result.current.pending).toBeUndefined()
  })
})
