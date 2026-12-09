import {act, renderHook} from '@testing-library/react-native'

import {type app} from '#/lexicons'
import {useRefreshableSuggestions} from './useRefreshableSuggestions'

function profile(handle: string) {
  return {
    did: `did:plc:${handle}`,
    handle,
  } as app.bsky.actor.defs.ProfileViewBasic
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return {promise, resolve}
}

describe('useRefreshableSuggestions', () => {
  const aliceItems = [profile('alice-view')]

  it('shows the editor’s suggestions until refreshed', () => {
    const autocomplete = jest.fn()
    const {result} = renderHook(() =>
      useRefreshableSuggestions({items: aliceItems, query: 'a', autocomplete}),
    )
    expect(result.current.suggestions).toBe(aliceItems)
    expect(autocomplete).not.toHaveBeenCalled()
  })

  it('replaces the previous suggestions with a new search on refresh', async () => {
    const search = deferred<app.bsky.actor.defs.ProfileViewBasic[]>()
    const autocomplete = jest.fn(() => search.promise)
    const {result} = renderHook(() =>
      useRefreshableSuggestions({items: aliceItems, query: 'a', autocomplete}),
    )

    act(() => result.current.refresh())
    expect(autocomplete).toHaveBeenCalledWith({query: 'a'})
    // The previous account's suggestions are gone while loading.
    expect(result.current.suggestions).toBeUndefined()

    const bobItems = [profile('bob-view')]
    await act(() => {
      search.resolve(bobItems)
      return search.promise
    })
    expect(result.current.suggestions).toEqual(bobItems)
  })

  it('keeps only the latest refresh', async () => {
    const first = deferred<app.bsky.actor.defs.ProfileViewBasic[]>()
    const second = deferred<app.bsky.actor.defs.ProfileViewBasic[]>()
    const autocomplete = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const {result} = renderHook(() =>
      useRefreshableSuggestions({items: aliceItems, query: 'a', autocomplete}),
    )

    act(() => result.current.refresh())
    act(() => result.current.refresh())
    await act(() => {
      second.resolve([profile('latest')])
      return second.promise
    })
    await act(() => {
      first.resolve([profile('stale')])
      return first.promise
    })
    expect(result.current.suggestions).toEqual([profile('latest')])
  })

  it('lets suggestions from a later keystroke take over', async () => {
    const autocomplete = jest.fn(() => Promise.resolve([profile('refreshed')]))
    const {result, rerender} = renderHook(
      ({items}: {items: app.bsky.actor.defs.ProfileViewBasic[]}) =>
        useRefreshableSuggestions({items, query: 'a', autocomplete}),
      {initialProps: {items: aliceItems}},
    )
    await act(() => {
      result.current.refresh()
      return Promise.resolve()
    })

    const typed = [profile('typed')]
    rerender({items: typed})
    expect(result.current.suggestions).toBe(typed)
  })
})
