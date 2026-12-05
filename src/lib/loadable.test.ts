import {type UseQueryResult} from '@tanstack/react-query'

import {loadableFromQuery} from './loadable'

/*
 * When a refetch fails, React Query reports status 'error' but keeps the data
 * it had.
 */
it('keeps data ready after a failed refetch', () => {
  const data = {threadgateAllowRules: []}
  const query = {
    status: 'error',
    data,
    error: new Error('offline'),
  } as unknown as UseQueryResult<typeof data>
  expect(loadableFromQuery(query)).toEqual({status: 'ready', value: data})
})
