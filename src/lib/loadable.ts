import {type UseQueryResult} from '@tanstack/react-query'

/**
 * A value read asynchronously. "Not loaded yet" and "failed" are states of
 * their own, so neither can be mistaken for a value, a default or an empty
 * result.
 */
export type Loadable<T> =
  | {status: 'loading'}
  | {status: 'error'; error: unknown}
  | {status: 'ready'; value: T}

/**
 * A React Query result as a {@link Loadable}. Data kept from an earlier fetch
 * stays ready when a refetch fails.
 */
export function loadableFromQuery<T>(query: UseQueryResult<T>): Loadable<T> {
  if (query.data !== undefined) {
    return {status: 'ready', value: query.data}
  }
  switch (query.status) {
    case 'pending':
      return {status: 'loading'}
    case 'error':
      return {status: 'error', error: query.error}
    case 'success':
      return {status: 'ready', value: query.data}
  }
}
