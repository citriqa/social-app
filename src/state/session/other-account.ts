/**
 * Whether a DID names a signed-in account other than the current one: the one
 * test for code that can act or read as another account, such as the composer
 * posting as one. Returns that account's DID, or undefined when it names the
 * current account or none.
 *
 * Reading as an account. Hooks and query options that can read as a signed-in
 * account other than the current one take an optional `accountDid`:
 *
 * - Undefined, or the current account's DID: the current account's own query,
 *   exactly as without it - the same key, persistence, shadows and
 *   invalidation, read through the current session.
 * - Another signed-in account's DID: an account-scoped query, read through
 *   that account's own session (`getAccountClients`) and cached under its own
 *   `account*` root by `createViewerQueryKey`, with that account as the
 *   viewer. It is never persisted, the current account's mutations and
 *   shadows leave it be, and it is removed once the account signs out (see
 *   `useRemoveSignedOutAccountQueries`).
 *
 * Generic over the DID's type so that DIDs held as plain strings, such as the
 * session reducer's current DID, are compared the same way.
 */
export function getOtherAccountDid<Did extends string>(
  accountDid: Did | undefined,
  currentAccountDid: string | undefined,
): Did | undefined {
  return accountDid && accountDid !== currentAccountDid ? accountDid : undefined
}
