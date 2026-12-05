import {type DidString} from '@atproto/syntax'

import {type AccountClients} from '#/state/session'

/**
 * Resolves the clients of a signed-in account, current or not; see
 * `useGetAccountClients`. Query options factories that read as a named account
 * take one of these.
 */
export type GetAccountClients = (did: DidString) => Promise<AccountClients>
