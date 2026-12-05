import {wrapSessionReducerForLogging} from './logging'
import {type SecondarySessionChange} from './secondary-sessions'
import {createPublicSessionBundle} from './session-core'
import {withoutSessionTokens} from './session-data'
import {type AtpSessionEvent, refreshJwtOf, type SessionAccount} from './types'

// Keep session internals outside the reducer's static view of a bundle.
type OpaqueSessionBundle = {
  readonly service: URL
}

type BundleState = {
  readonly bundle: OpaqueSessionBundle
  readonly did: string | undefined
}

export type State = {
  readonly accounts: SessionAccount[]
  readonly currentBundleState: BundleState
  needsPersist: boolean // Cleared after persistence is scheduled.
}

export type Action =
  | {
      type: 'received-session-event'
      bundle: OpaqueSessionBundle
      accountDid: string
      refreshedAccount: SessionAccount | undefined
      /** The refresh token a refresh consumed, for 'update' events. */
      previousRefreshJwt?: string
      sessionEvent: AtpSessionEvent
    }
  | {
      /**
       * A change reported by the secondary session of a non-current account,
       * or by one retired or discarded while its refresh was in flight.
       */
      type: 'received-secondary-session-event'
      accountDid: string
      change: SecondarySessionChange
    }
  | {
      type: 'switched-to-account'
      newBundle: OpaqueSessionBundle
      newAccount: SessionAccount
    }
  | {
      // Replace an immutable session from synced or rescued tokens without rebroadcasting.
      type: 'replaced-current-bundle'
      newBundle: OpaqueSessionBundle
      newAccount: SessionAccount
    }
  | {
      type: 'removed-account'
      accountDid: string
    }
  | {
      type: 'logged-out-current-account'
    }
  | {
      type: 'logged-out-every-account'
    }
  | {
      type: 'synced-accounts'
      syncedAccounts: SessionAccount[]
      syncedCurrentDid: string | undefined
    }
  | {
      type: 'partial-refresh-session'
      accountDid: string
      patch: Pick<SessionAccount, 'emailConfirmed' | 'emailAuthFactor'>
    }

function createPublicBundleState(): BundleState {
  return {
    bundle: createPublicSessionBundle(),
    did: undefined,
  }
}

/**
 * Whether the refresh of a session that is no longer the account's live one
 * may be stored: one that was already in flight when its session was replaced,
 * retired or discarded, or that a dropped resume made. It rotated the tokens
 * on the server all the same, which spent the stored refresh token, so its
 * result is kept, but only if it is for the same account and only while the
 * stored entry still holds the token that refresh consumed: an account signed
 * out, removed or moved to a newer generation meanwhile is left alone.
 */
function keepsInFlightRefresh(
  existingAccount: SessionAccount | undefined,
  accountDid: string,
  refreshedAccount: SessionAccount | undefined,
  /** The refresh token the refresh consumed. */
  consumedRefreshJwt: string | undefined,
): refreshedAccount is SessionAccount {
  return (
    !!existingAccount &&
    !!consumedRefreshJwt &&
    refreshedAccount?.did === accountDid &&
    refreshJwtOf(existingAccount) === consumedRefreshJwt
  )
}

export function getInitialState(persistedAccounts: SessionAccount[]): State {
  return {
    accounts: persistedAccounts,
    currentBundleState: createPublicBundleState(),
    needsPersist: false,
  }
}

let reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case 'received-session-event': {
      const {bundle, accountDid, sessionEvent} = action
      /*
       * The refreshed account is built from the server's response, and nothing
       * upstream checks that it names the account that refreshed. A session for
       * another DID must not replace this account's entry, and the session that
       * produced it can't be trusted either, so treat it like an expiry.
       */
      const refreshedAccount =
        action.refreshedAccount?.did === accountDid
          ? action.refreshedAccount
          : undefined
      if (bundle !== state.currentBundleState.bundle) {
        /*
         * Stale bundles must neither log out the current account nor restore
         * tokens after logout or an account switch. Only a refresh that was
         * already in flight is kept, see `keepsInFlightRefresh`.
         */
        if (
          sessionEvent === 'update' &&
          keepsInFlightRefresh(
            state.accounts.find(a => a.did === accountDid),
            accountDid,
            refreshedAccount,
            action.previousRefreshJwt,
          )
        ) {
          return {
            ...state,
            accounts: state.accounts.map(a =>
              a.did === accountDid ? refreshedAccount : a,
            ),
            needsPersist: true,
          }
        }
        return state
      }
      if (sessionEvent === 'network-error') {
        // Assume it's transient.
        return state
      }
      const existingAccount = state.accounts.find(a => a.did === accountDid)
      if (
        !existingAccount ||
        JSON.stringify(existingAccount) === JSON.stringify(refreshedAccount)
      ) {
        return state
      }
      return {
        accounts: state.accounts.map(a => {
          if (a.did === accountDid) {
            // If we didn't receive a refreshed account, clear out the tokens.
            return refreshedAccount ?? withoutSessionTokens(a)
          } else {
            return a
          }
        }),
        currentBundleState: refreshedAccount
          ? state.currentBundleState
          : createPublicBundleState(), // Log out if expired.
        needsPersist: true,
      }
    }
    case 'received-secondary-session-event': {
      const {accountDid, change} = action
      if (
        accountDid === state.currentBundleState.did &&
        change.type !== 'rotated-in-flight'
      ) {
        // The live bundle owns the current account's tokens.
        return state
      }
      const existingAccount = state.accounts.find(a => a.did === accountDid)
      if (!existingAccount) {
        // Removed while a request was in flight; don't resurrect it.
        return state
      }
      /*
       * Each change names the refresh token it is about. If that is no longer
       * the stored one, the account was signed out, or its tokens were
       * replaced since, and the change must not undo that.
       */
      const storedRefreshJwt = refreshJwtOf(existingAccount)
      let nextAccount: SessionAccount
      switch (change.type) {
        case 'updated':
          if (storedRefreshJwt !== change.previousRefreshJwt) {
            return state
          }
          /*
           * The account is built from the server's response. A session for
           * another DID must not replace this account's entry, and the session
           * that produced it can't be trusted either, so treat it like an
           * expiry, as for the live bundle.
           */
          nextAccount =
            change.account.did === accountDid
              ? change.account
              : withoutSessionTokens(existingAccount)
          break
        case 'rotated-in-flight':
          // Kept like a replaced live bundle's refresh, whether or not the account is current now.
          if (
            !keepsInFlightRefresh(
              existingAccount,
              accountDid,
              change.account,
              change.previousRefreshJwt,
            )
          ) {
            return state
          }
          nextAccount = change.account
          break
        case 'expired':
          if (storedRefreshJwt !== change.refreshJwt) {
            return state
          }
          nextAccount = withoutSessionTokens(existingAccount)
          break
        default:
          change satisfies never
          return state
      }
      if (JSON.stringify(existingAccount) === JSON.stringify(nextAccount)) {
        return state
      }
      return {
        ...state,
        accounts: state.accounts.map(a =>
          a.did === accountDid ? nextAccount : a,
        ),
        needsPersist: true,
      }
    }
    case 'switched-to-account': {
      const {newAccount, newBundle} = action
      return {
        accounts: [
          newAccount,
          ...state.accounts.filter(a => a.did !== newAccount.did),
        ],
        currentBundleState: {
          did: newAccount.did,
          bundle: newBundle,
        },
        needsPersist: true,
      }
    }
    case 'replaced-current-bundle': {
      const {newBundle, newAccount} = action
      return {
        ...state,
        currentBundleState: {
          did: state.currentBundleState.did,
          bundle: newBundle,
        },
        accounts: state.accounts.map(a =>
          a.did === newAccount.did ? newAccount : a,
        ),
        needsPersist: false, // Synced from another tab. Don't persist to avoid cycles.
      }
    }
    case 'removed-account': {
      const {accountDid} = action
      return {
        accounts: state.accounts.filter(a => a.did !== accountDid),
        currentBundleState:
          state.currentBundleState.did === accountDid
            ? createPublicBundleState() // Log out if removing the current one.
            : state.currentBundleState,
        needsPersist: true,
      }
    }
    case 'logged-out-current-account': {
      const {currentBundleState} = state
      const accountDid = currentBundleState.did
      return {
        accounts: state.accounts.map(a =>
          a.did === accountDid ? withoutSessionTokens(a) : a,
        ),
        currentBundleState: createPublicBundleState(),
        needsPersist: true,
      }
    }
    case 'logged-out-every-account': {
      return {
        // Clear tokens for *every* account (this is a hard logout).
        accounts: state.accounts.map(withoutSessionTokens),
        currentBundleState: createPublicBundleState(),
        needsPersist: true,
      }
    }
    case 'synced-accounts': {
      const {syncedAccounts, syncedCurrentDid} = action
      return {
        accounts: syncedAccounts,
        currentBundleState:
          syncedCurrentDid === state.currentBundleState.did
            ? state.currentBundleState
            : createPublicBundleState(), // Log out if different user.
        needsPersist: false, // Synced from another tab. Don't persist to avoid cycles.
      }
    }
    case 'partial-refresh-session': {
      const {accountDid, patch} = action

      // PasswordSession has no setter; consumers read these fields from the account.
      return {
        ...state,
        accounts: state.accounts.map(a => {
          if (a.did === accountDid) {
            return {
              ...a,
              emailConfirmed: patch.emailConfirmed ?? a.emailConfirmed,
              emailAuthFactor: patch.emailAuthFactor ?? a.emailAuthFactor,
            }
          }
          return a
        }),
        needsPersist: true,
      }
    }
  }
}
reducer = wrapSessionReducerForLogging(reducer)
export {reducer}
