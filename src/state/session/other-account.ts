/**
 * Whether a DID names a signed-in account other than the current one: the one
 * test for code that can act or read as another account. Returns that
 * account's DID, or undefined when it names the current account or none.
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
