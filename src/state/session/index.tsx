import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {type Client} from '@atproto/lex'
import {type SessionData} from '@atproto/lex-password-session'
import {type DidString} from '@atproto/syntax'

import {logger} from '#/lib/notifications/util'
import * as persisted from '#/state/persisted'
import {useCloseAllActiveElements} from '#/state/util'
import {useGlobalDialogsControlContext} from '#/components/dialogs/Context'
import {AnalyticsContext, useAnalyticsBase, utils} from '#/analytics'
import {IS_WEB} from '#/env'
import {com} from '#/lexicons'
import {emitSessionDropped} from '../events'
import {getPublicAppviewClient} from './clients'
import {createSessionBundleAndCreateAccount} from './create-account'
import {reportSessionFailure} from './diagnostics'
import {pickExpiryRescueCandidate} from './expiry-rescue'
import {mergeAccountsForWrite} from './merge-accounts'
import {type Action, getInitialState, reducer, type State} from './reducer'
import {applyRotations, RefreshesInFlight} from './refreshes-in-flight'
import {
  type AccountClients,
  SecondaryAccountSignedOutError,
  type SecondarySessionChange,
  SecondarySessionEvictedError,
  SecondarySessionPool,
  toAccountClients,
} from './secondary-sessions'
import {
  type AtpSessionEvent,
  bundleRefreshActivity,
  createSessionBundleAndLogin,
  createSessionBundleAndResume,
  createSessionBundleFromStoredAccount,
  disposeBundle,
  type PublicSessionBundle,
  retireBundle,
  type SessionBundle,
  sessionDataToSessionAccount,
} from './session-core'
export {
  getOtherSignedInAccounts,
  isAccountSignedIn,
  isSignupQueued,
} from './session-data'
import {
  addSessionDebugLog,
  getBundleId,
  redactAccount,
  redactPersistedSession,
  redactSessionData,
  redactState,
} from './logging'
import {getOtherSignedInAccounts, hasSessionTokens} from './session-data'
import {signOutOnServer} from './util'
export {
  type AccountClients,
  SecondaryAccountSignedOutError,
} from './secondary-sessions'
export type {SessionAccount} from '#/state/session/types'

import {clearPersistedQueryStorage} from '#/lib/persisted-query-storage'
import {
  type SessionAccount,
  type SessionApiContext,
  type SessionStateContext,
} from '#/state/session/types'
import {useOnboardingDispatch} from '#/state/shell/onboarding'
import {
  clearAgeAssuranceServerDataForAll,
  clearAgeAssuranceServerDataForDid,
} from '#/ageAssurance/data'

const StateContext = createContext<SessionStateContext>({
  accounts: [],
  currentAccount: undefined,
  hasSession: false,
})
StateContext.displayName = 'SessionStateContext'

/** Active account bundle, or the public bundle when logged out. */
const BundleContext = createContext<SessionBundle | PublicSessionBundle | null>(
  null,
)
BundleContext.displayName = 'SessionBundleContext'

const ApiContext = createContext<SessionApiContext>({
  createAccount: async () => {},
  login: async () => {},
  logoutCurrentAccount: () => {},
  logoutEveryAccount: () => {},
  resumeSession: async () => {},
  removeAccount: () => {},
  partialRefreshSession: async () => {},
  refreshSession: () => Promise.resolve(undefined),
  getAccountClients: did =>
    Promise.reject(new SecondaryAccountSignedOutError(did)),
  getCurrentAccountDid: () => undefined,
})
ApiContext.displayName = 'SessionApiContext'

/** Actions that sign accounts out, which are then signed out on the server. */
const SIGN_OUT_ACTIONS: ReadonlySet<Action['type']> = new Set([
  'logged-out-current-account',
  'logged-out-every-account',
  'removed-account',
])

class SessionStore {
  private state: State
  private listeners = new Set<() => void>()
  /**
   * The account another tab made current, while this tab is logged out and
   * still resuming it. Persisting "no current account" in that window would
   * log every other tab out, so writes keep this account current instead.
   */
  private adoptingDid: string | undefined
  /**
   * Bundles replaced since the provider last disposed them. Several can pile
   * up before React commits, and only the one rendered last is seen by the
   * provider's own state.
   */
  private replacedBundles: (SessionBundle | PublicSessionBundle)[] = []

  constructor(private refreshes: RefreshesInFlight) {
    // Careful: By the time this runs, `persisted` needs to already be filled.
    const initialState = getInitialState(persisted.get('session').accounts)
    addSessionDebugLog({type: 'reducer:init', state: redactState(initialState)})
    this.state = initialState
  }

  getState = (): State => {
    return this.state
  }

  /**
   * Hand over the bundles replaced since the last call, for disposal, except
   * `rendered`, which components may still be rendering against.
   */
  takeReplacedBundles(
    rendered: SessionBundle | PublicSessionBundle,
  ): (SessionBundle | PublicSessionBundle)[] {
    const replaced = this.replacedBundles.filter(b => b !== rendered)
    this.replacedBundles = this.replacedBundles.filter(b => b === rendered)
    return replaced
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Whether this tab is still adopting `did`, the account another tab made
   * current: it has no current account of its own yet, and storage still has
   * `did` current and signed in.
   */
  isAdopting(did: string) {
    if (this.adoptingDid !== did) {
      return false
    }
    const {accounts, currentAccount} = persisted.readLatest('session')
    return (
      currentAccount?.did === did &&
      accounts.some(a => a.did === did && hasSessionTokens(a))
    )
  }

  dispatch = (action: Action) => {
    const prevState = this.state
    const nextState = reducer(prevState, action)
    this.state = nextState
    const outgoing = prevState.currentBundleState
    const incoming = nextState.currentBundleState
    if (incoming.bundle !== outgoing.bundle) {
      /*
       * From this dispatch on, other sessions may be built from the tokens the
       * outgoing bundle holds, so it stops refreshing now rather than when the
       * provider disposes it after the next commit. A refresh it already sent
       * is still reported, and a sign-out of its account waits for it.
       */
      retireBundle(outgoing.bundle as unknown as SessionBundle)
      this.replacedBundles.push(
        outgoing.bundle as unknown as SessionBundle | PublicSessionBundle,
      )
      const activity = bundleRefreshActivity(
        incoming.bundle as unknown as SessionBundle | PublicSessionBundle,
      )
      if (incoming.did && activity) {
        this.refreshes.track(incoming.did, activity)
      }
    }
    if (incoming.did) {
      this.adoptingDid = undefined
    } else if (action.type === 'synced-accounts') {
      // The provider resumes the synced current account if it has tokens.
      this.adoptingDid = action.syncedAccounts.find(
        a => a.did === action.syncedCurrentDid && hasSessionTokens(a),
      )?.did
    } else if (action.type === 'logged-out-every-account') {
      this.adoptingDid = undefined
    }
    // Persist synchronously without waiting for the React render cycle.
    if (nextState.needsPersist) {
      nextState.needsPersist = false
      const currentDid = incoming.did ?? this.adoptingDid
      const stored = persisted.readLatest('session')
      const accounts = mergeAccountsForWrite({
        prev: prevState.accounts,
        next: nextState.accounts,
        stored: stored.accounts,
        signedOutEveryAccount: action.type === 'logged-out-every-account',
      })
      const signedIn = (did: string | undefined) =>
        did
          ? accounts.find(a => a.did === did && hasSessionTokens(a))
          : undefined
      /*
       * If storage no longer has this tab's current account signed in, or
       * this tab has none, keep the stored current account rather than
       * telling every tab to log out. Only signing that account out here
       * leaves no current account.
       */
      const persistedData = {
        accounts,
        currentAccount:
          signedIn(currentDid) ?? signedIn(stored.currentAccount?.did),
      }
      if (SIGN_OUT_ACTIONS.has(action.type)) {
        this.signOutOnServer(stored.accounts, accounts)
      }
      addSessionDebugLog({
        type: 'persisted:broadcast',
        data: redactPersistedSession(persistedData),
      })
      void persisted.write('session', persistedData)
    }
    for (const did of signedOutDids(prevState.accounts, nextState.accounts)) {
      clearAgeAssuranceServerDataForDid({did})
      void clearPersistedQueryStorage(did)
    }
    this.listeners.forEach(listener => listener())
  }

  /**
   * Sign out on the server every account a write signs out: each one that
   * was `stored` signed in and is not in the `merged` accounts written over
   * it. These are the accounts and newest tokens every tab sees, which may
   * include an account another tab added or a token it rotated that this tab
   * has not heard of yet.
   */
  private signOutOnServer(stored: SessionAccount[], merged: SessionAccount[]) {
    const dropped = stored.filter(
      account =>
        hasSessionTokens(account) &&
        !merged.some(a => a.did === account.did && hasSessionTokens(a)),
    )
    if (!dropped.length) {
      return
    }
    signOutOnServer(dropped, account => this.refreshes.generations(account))
      .then(() => logger.debug('Signed out on server'))
      .catch(err => {
        logger.error('Failed to sign out on server', {error: err})
      })
  }
}

/**
 * The accounts that `prev` holds and `next` signs out or removes, whether this
 * tab did that or another tab's write was synced. Data kept per account, its
 * age assurance server data and its persisted query cache, is cleared for them
 * in every tab: a tab that still held it would write it back to storage the
 * tabs share.
 */
function signedOutDids(prev: SessionAccount[], next: SessionAccount[]) {
  return prev
    .filter(account => {
      const after = next.find(a => a.did === account.did)
      return !after || (hasSessionTokens(account) && !hasSessionTokens(after))
    })
    .map(account => account.did)
}

/**
 * A newer stored generation of an account's tokens to fall back on when
 * `dyingRefreshJwt` is rejected: another tab may have rotated the token this
 * one was still using. Records the dying token as failed, so a session that
 * keeps expiring eventually gives up instead of looping.
 */
function findExpiryRescueCandidate({
  store,
  failedExpiryTokens,
  accountDid,
  dyingRefreshJwt,
}: {
  store: SessionStore
  failedExpiryTokens: Map<string, Set<string>>
  accountDid: string
  dyingRefreshJwt: string
}): SessionAccount | undefined {
  let failedSet = failedExpiryTokens.get(accountDid)
  if (!failedSet) {
    failedSet = new Set()
    failedExpiryTokens.set(accountDid, failedSet)
  }
  failedSet.add(dyingRefreshJwt)

  const persistedCandidate = persisted
    .readLatest('session')
    .accounts.find(a => a.did === accountDid)
  const reducerCandidate = store
    .getState()
    .accounts.find(a => a.did === accountDid)
  return pickExpiryRescueCandidate({
    dyingRefreshJwt,
    candidates: [persistedCandidate, reducerCandidate],
    failedRefreshJwts: failedSet,
  })
}

/**
 * How many times `getAccountClients` reads the stored account and asks for its
 * clients before giving up on tokens that keep changing underneath it.
 */
const MAX_ACCOUNT_CLIENTS_ATTEMPTS = 3

/**
 * How many times a resume starts over from the stored account when the
 * account's tokens change while it is in flight.
 */
const MAX_RESUME_ATTEMPTS = 3

/**
 * How many times a tab tries to resume the account another tab made current
 * when the resume fails.
 */
const MAX_ADOPTION_ATTEMPTS = 3

/**
 * Whether `accounts` stores `refreshJwt` for `did`, for the session-failure
 * diagnostic of a session that expired with that token.
 */
function storesRefreshJwt(
  accounts: readonly SessionAccount[],
  did: string,
  refreshJwt: string,
) {
  return accounts.find(a => a.did === did)?.refreshJwt === refreshJwt
}

/**
 * The account as every tab sees it now: the latest stored entry, which holds
 * any rotation, sign-out or removal another tab made, even before this tab has
 * heard of it. Every change this tab makes is stored as it is dispatched.
 */
function readStoredAccount(did: string): SessionAccount | undefined {
  return persisted.readLatest('session').accounts.find(a => a.did === did)
}

export function Provider({children}: React.PropsWithChildren<{}>) {
  const ax = useAnalyticsBase()
  const cancelPendingTask = useOneTaskAtATime()
  /** Every session of each account that may still refresh its tokens. */
  const [refreshes] = useState(() => new RefreshesInFlight())
  // eslint-disable-next-line react/hook-use-state
  const [store] = useState(() => new SessionStore(refreshes))
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const onboardingDispatch = useOnboardingDispatch()

  // Refresh-token generations that have already failed during expiry rescue.
  const failedExpiryTokensRef = useRef<Map<string, Set<string>>>(new Map())
  /*
   * Rescued bundles need this callback for their own events. A ref avoids a
   * self-reference in the callback's dependency list. It is filled by the
   * insertion effect below, which commits well before any session hook can
   * fire: hooks are armed only after an asynchronous session factory resolves.
   */
  const onSessionChangeRef = useRef<
    | ((
        bundle: SessionBundle,
        accountDid: string,
        sessionEvent: AtpSessionEvent,
        sessionData?: SessionData,
      ) => void)
    | null
  >(null)

  const onSessionChange = useCallback(
    (
      bundle: SessionBundle,
      accountDid: string,
      sessionEvent: AtpSessionEvent,
      sessionData?: SessionData,
    ) => {
      let matchesPersistedSnapshot: boolean | undefined
      /*
       * Only the live bundle may reset the expiry-rescue bookkeeping: a stale
       * bundle's late update would otherwise clear the failed-generation set
       * that bounds the rescue loop. (Its dispatch below is separately dropped
       * by the reducer's identity guard.)
       */
      if (
        sessionEvent === 'update' &&
        sessionData &&
        (store.getState().currentBundleState.bundle as unknown as
          SessionBundle | PublicSessionBundle) === bundle
      ) {
        failedExpiryTokensRef.current.get(accountDid)?.clear()
      }

      /*
       * PasswordSession invokes its hooks before updating its live getter. Use
       * the delivered payload so a refresh persists the newly rotated tokens.
       *
       * A refresh payload carries no didDoc unless the server sends one, so the
       * stored account's `pdsUrl` is threaded in as the fallback. Without it the
       * refresh would persist `pdsUrl: undefined` and the next cold start would
       * route pre-refresh requests to the entryway instead of the PDS.
       */
      const refreshedAccount =
        sessionEvent === 'update' && sessionData
          ? sessionDataToSessionAccount(
              sessionData,
              sessionData.service,
              store.getState().accounts.find(a => a.did === accountDid)?.pdsUrl,
            )
          : undefined

      /*
       * A stale tab may expire a token after another tab has already rotated it.
       * Prefer a newer persisted or reducer generation over logging every tab
       * out. Failed generations are recorded and bounded to guarantee that a
       * repeatedly expiring session eventually falls through to logout.
       */
      if (sessionEvent === 'expired') {
        const current = store.getState()
        const currentBundle = current.currentBundleState.bundle as unknown as
          SessionBundle | PublicSessionBundle
        const dyingRefreshJwt = sessionData?.refreshJwt
        // Stale bundle events are handled by the reducer's identity guard.
        if (
          currentBundle === bundle &&
          current.currentBundleState.did === accountDid &&
          dyingRefreshJwt
        ) {
          matchesPersistedSnapshot = storesRefreshJwt(
            persisted.readLatest('session').accounts,
            accountDid,
            dyingRefreshJwt,
          )
          const candidate = findExpiryRescueCandidate({
            store,
            failedExpiryTokens: failedExpiryTokensRef.current,
            accountDid,
            dyingRefreshJwt,
          })
          if (candidate) {
            const rebuilt = createSessionBundleFromStoredAccount(
              candidate,
              onSessionChangeRef.current!,
            )
            if (rebuilt) {
              store.dispatch({
                type: 'replaced-current-bundle',
                newBundle: rebuilt.bundle,
                newAccount: rebuilt.account,
              })
              return
            }
          }
        }
      }

      /*
       * The reducer refuses a refreshed session for another account and logs
       * the current one out. Report that, without the foreign session's data.
       */
      if (
        sessionEvent === 'update' &&
        sessionData &&
        sessionData.did !== accountDid &&
        store.getState().currentBundleState.bundle === bundle
      ) {
        reportSessionFailure(bundle, {phase: 'active', reason: 'did-mismatch'})
      }

      // Only the current bundle may report that its session was dropped.
      if (
        sessionEvent === 'expired' &&
        store.getState().currentBundleState.bundle === bundle
      ) {
        reportSessionFailure(bundle, {
          phase: 'active',
          matchesCurrentSnapshot: sessionData?.refreshJwt
            ? storesRefreshJwt(
                store.getState().accounts,
                accountDid,
                sessionData.refreshJwt,
              )
            : undefined,
          matchesPersistedSnapshot,
        })
        emitSessionDropped()
      }
      /*
       * The live getter still holds the tokens the refresh consumed. A stale
       * bundle's refresh is only kept while the stored entry holds them too.
       */
      const previousRefreshJwt =
        refreshedAccount && !bundle.session.destroyed
          ? bundle.session.session.refreshJwt
          : undefined

      // Bundle identity prevents stale sessions from changing the active account.
      store.dispatch({
        type: 'received-session-event',
        bundle,
        refreshedAccount,
        previousRefreshJwt,
        accountDid,
        sessionEvent,
      })
    },
    [store],
  )
  /*
   * Writing the ref during render is forbidden under React Compiler. An
   * insertion effect is the earliest commit-time slot, and the only reader
   * (`onSessionChange`'s expiry-rescue path) runs from armed session hooks,
   * which cannot fire before the first commit.
   */
  useInsertionEffect(() => {
    onSessionChangeRef.current = onSessionChange
  }, [onSessionChange])

  /*
   * Sessions for the signed-in accounts other than the current one. Their
   * changes reach the store the way the live bundle's do: a rotation is stored,
   * and a rejected token first looks for a newer stored generation to adopt.
   */
  const [secondaryPool] = useState(
    () =>
      new SecondarySessionPool((accountDid, change) => {
        let storedChange: SecondarySessionChange = change
        switch (change.type) {
          case 'updated':
            if (change.account.did === accountDid) {
              failedExpiryTokensRef.current.get(accountDid)?.clear()
            }
            break
          case 'rotated-in-flight':
            break
          case 'expired': {
            const matchesPersistedSnapshot = storesRefreshJwt(
              persisted.readLatest('session').accounts,
              accountDid,
              change.refreshJwt,
            )
            const candidate = findExpiryRescueCandidate({
              store,
              failedExpiryTokens: failedExpiryTokensRef.current,
              accountDid,
              dyingRefreshJwt: change.refreshJwt,
            })
            if (candidate) {
              storedChange = {
                type: 'updated',
                previousRefreshJwt: change.refreshJwt,
                account: candidate,
              }
            } else {
              // Reported like the live bundle's expiry.
              change.reportFailure?.({
                phase: 'active',
                matchesCurrentSnapshot: storesRefreshJwt(
                  store.getState().accounts,
                  accountDid,
                  change.refreshJwt,
                ),
                matchesPersistedSnapshot,
              })
            }
            break
          }
          default:
            change satisfies never
        }
        store.dispatch({
          type: 'received-secondary-session-event',
          accountDid,
          change: storedChange,
        })
      }, refreshes),
  )
  /*
   * Kept in step with the store synchronously, on every dispatch rather than
   * after the next render: a session must not refresh its account's tokens
   * once the account is signed out, removed, switched to or updated elsewhere.
   */
  useEffect(() => {
    const onStoreChange = () => {
      const {accounts, currentBundleState} = store.getState()
      secondaryPool.sync(accounts, currentBundleState.did)
    }
    onStoreChange()
    const unsubscribe = store.subscribe(onStoreChange)
    return () => {
      unsubscribe()
      secondaryPool.evictAll()
    }
  }, [store, secondaryPool])

  const createAccount = useCallback<SessionApiContext['createAccount']>(
    async (params, metrics) => {
      addSessionDebugLog({type: 'method:start', method: 'createAccount'})
      const signal = cancelPendingTask()
      ax.metric('account:create:begin', {})
      const {bundle, account} = await createSessionBundleAndCreateAccount(
        params,
        onSessionChange,
      )

      if (signal.aborted) {
        // The factory returns an armed bundle, so a superseded signup must dispose it.
        disposeBundle(bundle)
        return
      }
      store.dispatch({
        type: 'switched-to-account',
        newBundle: bundle,
        newAccount: account,
      })
      ax.metric('account:create:success', metrics, {
        session: utils.accountToSessionMetadata(account),
      })
      addSessionDebugLog({
        type: 'method:end',
        method: 'createAccount',
        account: redactAccount(account),
      })
    },
    [ax, store, onSessionChange, cancelPendingTask],
  )

  const login = useCallback<SessionApiContext['login']>(
    async (params, logContext) => {
      addSessionDebugLog({type: 'method:start', method: 'login'})
      const signal = cancelPendingTask()
      const {bundle, account} = await createSessionBundleAndLogin(
        params,
        onSessionChange,
      )

      if (signal.aborted) {
        // The factory returns an armed bundle, so a superseded login must dispose it.
        disposeBundle(bundle)
        return
      }
      store.dispatch({
        type: 'switched-to-account',
        newBundle: bundle,
        newAccount: account,
      })
      ax.metric(
        'account:loggedIn',
        {logContext, withPassword: true},
        {session: utils.accountToSessionMetadata(account)},
      )
      addSessionDebugLog({
        type: 'method:end',
        method: 'login',
        account: redactAccount(account),
      })
    },
    [ax, store, onSessionChange, cancelPendingTask],
  )

  const logoutCurrentAccount = useCallback<
    SessionApiContext['logoutCurrentAccount']
  >(
    logContext => {
      addSessionDebugLog({type: 'method:start', method: 'logout'})
      cancelPendingTask()
      const prevState = store.getState()
      store.dispatch({
        type: 'logged-out-current-account',
      })
      ax.metric(
        'account:loggedOut',
        {logContext, scope: 'current'},
        {
          session: utils.accountToSessionMetadata(
            prevState.accounts.find(
              a => a.did === prevState.currentBundleState.did,
            ),
          ),
        },
      )
      addSessionDebugLog({type: 'method:end', method: 'logout'})
      // reset onboarding flow on logout
      onboardingDispatch({type: 'skip'})
    },
    [ax, store, cancelPendingTask, onboardingDispatch],
  )

  const logoutEveryAccount = useCallback<
    SessionApiContext['logoutEveryAccount']
  >(
    logContext => {
      addSessionDebugLog({type: 'method:start', method: 'logout'})
      cancelPendingTask()
      const prevState = store.getState()
      store.dispatch({
        type: 'logged-out-every-account',
      })
      ax.metric(
        'account:loggedOut',
        {logContext, scope: 'every'},
        {
          session: utils.accountToSessionMetadata(
            prevState.accounts.find(
              a => a.did === prevState.currentBundleState.did,
            ),
          ),
        },
      )
      addSessionDebugLog({type: 'method:end', method: 'logout'})
      clearAgeAssuranceServerDataForAll()
      for (const account of prevState.accounts) {
        void clearPersistedQueryStorage(account.did)
      }
      // reset onboarding flow on logout
      onboardingDispatch({type: 'skip'})
    },
    [store, cancelPendingTask, onboardingDispatch, ax],
  )

  /**
   * Make the stored account `did` current, resuming its session from the
   * tokens it holds.
   *
   * The account's other sessions are stopped first (see
   * `SecondarySessionPool.handOff`). The account is read as stored, not as the
   * caller last saw it, and resumed from the newest tokens a refresh of one of
   * its sessions, or of a live bundle that was replaced, already rotated to. A
   * refresh still in flight is not waited for (see `RefreshesInFlight`): if
   * its result changes the stored tokens before the resume lands, the resume
   * starts over from them, a bounded number of times. If the account is
   * signed out or removed meanwhile, it is not made current.
   *
   * Like other session work, a resume is dropped when newer work cancels it.
   * An adoption of the account another tab made current is not, as long as
   * this tab is still adopting that account (see `SessionStore.isAdopting`):
   * work such as removing another account is unrelated to it.
   */
  const resumeAccount = useCallback(
    async (
      did: string,
      {
        isSwitchingAccounts = false,
        isAdoption = false,
      }: {isSwitchingAccounts?: boolean; isAdoption?: boolean} = {},
    ) => {
      const signal = cancelPendingTask()
      const isCancelled = () =>
        signal.aborted && !(isAdoption && store.isAdopting(did))
      /*
       * The account is about to become current, and the bundle resumed here
       * refreshes its tokens from the start; no secondary session may hold
       * them until the resume has settled one way or the other.
       */
      const endHandOff = secondaryPool.handOff(did)
      try {
        for (let attempt = 1; ; attempt++) {
          const stored = readStoredAccount(did)
          if (!stored || !hasSessionTokens(stored)) {
            return
          }
          const resumedFrom = applyRotations(stored, refreshes.rotations(did))
          const {bundle, account} = await createSessionBundleAndResume(
            resumedFrom,
            onSessionChange,
            activity => refreshes.track(did, activity),
          )

          /*
           * A cross-tab logout may clear or remove the account while resume
           * is in flight, and another session may rotate its tokens. Check
           * the account entry rather than the current did so ordinary account
           * switching remains valid.
           */
          const latestRefreshJwt = readStoredAccount(did)?.refreshJwt
          const isUnchanged =
            !!latestRefreshJwt &&
            (latestRefreshJwt === stored.refreshJwt ||
              latestRefreshJwt === resumedFrom.refreshJwt)
          if (isCancelled() || !isUnchanged) {
            /*
             * The bundle's resume may have spent the stored token. Its result
             * is kept like that of a replaced bundle's refresh: only while
             * the account still holds the token it consumed.
             */
            if (account.refreshJwt !== resumedFrom.refreshJwt) {
              store.dispatch({
                type: 'received-session-event',
                bundle,
                accountDid: did,
                refreshedAccount: account,
                previousRefreshJwt: resumedFrom.refreshJwt,
                sessionEvent: 'update',
              })
            }
            // The factory returns an armed bundle, so a dropped resume must dispose it.
            disposeBundle(bundle)
            if (isCancelled() || !latestRefreshJwt) {
              return
            }
            if (attempt < MAX_RESUME_ATTEMPTS) {
              continue
            }
            throw new Error(
              'The tokens of the account kept changing while it was resumed',
            )
          }
          store.dispatch({
            type: 'switched-to-account',
            newBundle: bundle,
            newAccount: account,
          })
          addSessionDebugLog({
            type: 'method:end',
            method: 'resumeSession',
            account: redactAccount(account),
          })
          if (isSwitchingAccounts) {
            // reset onboarding flow on switch account
            onboardingDispatch({type: 'skip'})
          }
          return
        }
      } finally {
        endHandOff()
      }
    },
    [
      store,
      refreshes,
      secondaryPool,
      onSessionChange,
      cancelPendingTask,
      onboardingDispatch,
    ],
  )

  const resumeSession = useCallback<SessionApiContext['resumeSession']>(
    async (storedAccount, isSwitchingAccounts = false) => {
      addSessionDebugLog({
        type: 'method:start',
        method: 'resumeSession',
        account: redactAccount(storedAccount),
      })
      await resumeAccount(storedAccount.did, {isSwitchingAccounts})
    },
    [resumeAccount],
  )

  /**
   * Adopt the account another tab made current. A failed resume is retried,
   * a bounded number of times, while this tab is still adopting the account.
   */
  const adoptAccount = useCallback(
    async (did: string) => {
      addSessionDebugLog({
        type: 'method:start',
        method: 'resumeSession',
        account: redactAccount(readStoredAccount(did)),
      })
      for (let attempt = 1; ; attempt++) {
        try {
          await resumeAccount(did, {isAdoption: true})
          return
        } catch {
          // Stays logged out, as after any failed resume.
          if (attempt >= MAX_ADOPTION_ATTEMPTS || !store.isAdopting(did)) {
            return
          }
        }
      }
    },
    [store, resumeAccount],
  )

  const partialRefreshSession = useCallback<
    SessionApiContext['partialRefreshSession']
  >(async () => {
    /*
     * Read the live bundle rather than the one captured by this render: a
     * dispatch that lands before the next render would otherwise leave this
     * holding a disposed bundle, whose clients dispatch through a disabled
     * fetch.
     */
    const {bundle, did} = store.getState().currentBundleState
    const signal = cancelPendingTask()
    /* getSession targets the PDS; only the persisted account fields are patched. */
    const data = await (bundle as unknown as SessionBundle).pdsClient.call(
      com.atproto.server.getSession,
      {},
    )
    // A response for another account must not patch that account's entry.
    if (signal.aborted || data.did !== did) return
    store.dispatch({
      type: 'partial-refresh-session',
      accountDid: data.did,
      patch: {
        emailConfirmed: data.emailConfirmed,
        emailAuthFactor: data.emailAuthFactor,
      },
    })
  }, [store, cancelPendingTask])

  /**
   * Rotate the session's tokens and hand back the resulting account snapshot.
   *
   * Rejects when the rotation was a no-op, restoring the contract the
   * `agent.resumeSession(agent.session!)` call sites were written against.
   * `PasswordSession.refresh()` resolves with the
   * unchanged `SessionData` on a transient failure - a 500 or a network error
   * reported through `onUpdateFailure` - and reserves rejection for a
   * definitively dead session. Callers here all read resolution as "tokens
   * rotated": the verification dialogs close, `Deactivated` clears its error
   * state, and `SignupQueued` re-checks the token scope, so a resolved no-op
   * would report success or loop silently. Identity, not a field comparison, is
   * the signal: `PasswordSession` allocates a new object per successful
   * rotation and returns the existing one untouched otherwise. Capturing the
   * data immediately before the call also handles concurrent refreshes, since a
   * rotation another caller's queued refresh performed still differs from what
   * we captured.
   *
   * Like {@link partialRefreshSession}, the bundle comes from
   * `store.getState()` rather than the render's `state`: a dispatch landing
   * before the next render would otherwise leave this holding a disposed
   * bundle, and reading live also keeps the callback's identity stable across
   * unrelated state updates.
   */
  const refreshSession = useCallback<
    SessionApiContext['refreshSession']
  >(async () => {
    const bundle = store.getState().currentBundleState.bundle as unknown as
      SessionBundle | PublicSessionBundle
    if (!bundle.session) return undefined // logged out: nothing to refresh
    const before = bundle.session.session
    const after = await bundle.session.refresh()
    if (after === before) {
      throw new Error('Failed to refresh session')
    }
    /*
     * The user may have logged out or switched accounts while the refresh was
     * in flight. Reporting success then would run the caller's success path
     * (dialogs closing, success toasts, SignupQueued advancing) against an
     * account that is no longer active, so a stale bundle rejects instead.
     */
    if (
      (store.getState().currentBundleState.bundle as unknown) !==
      (bundle as unknown)
    ) {
      throw new Error('The session changed while it was being refreshed')
    }
    /*
     * The session's `onUpdated` hook dispatches the new tokens into the store,
     * but that lands a render away; this snapshot exposes them immediately.
     */
    return sessionDataToSessionAccount(after, after.service)
  }, [store])

  const getAccountClients = useCallback<SessionApiContext['getAccountClients']>(
    async did => {
      for (let attempt = 1; ; attempt++) {
        const {currentBundleState} = store.getState()
        if (currentBundleState.did === did) {
          return toAccountClients(
            did,
            currentBundleState.bundle as unknown as SessionBundle,
          )
        }
        const account = readStoredAccount(did)
        if (!account) {
          throw new SecondaryAccountSignedOutError(did)
        }
        try {
          return await secondaryPool.getClients(account)
        } catch (e) {
          /*
           * The tokens read above may have been handed to the live bundle or
           * replaced by a newer stored generation while this attempt was in
           * flight; try again with the account as stored now. The attempts
           * are bounded in case the stored tokens keep changing.
           */
          const latest = readStoredAccount(did)
          const shouldRetry =
            e instanceof SecondarySessionEvictedError ||
            (e instanceof SecondaryAccountSignedOutError &&
              !!latest &&
              hasSessionTokens(latest) &&
              latest.refreshJwt !== account.refreshJwt)
          if (shouldRetry && attempt < MAX_ACCOUNT_CLIENTS_ATTEMPTS) {
            continue
          }
          throw e
        }
      }
    },
    [store, secondaryPool],
  )

  const getCurrentAccountDid = useCallback<
    SessionApiContext['getCurrentAccountDid']
  >(
    () => store.getState().currentBundleState.did as DidString | undefined,
    [store],
  )

  const removeAccount = useCallback<SessionApiContext['removeAccount']>(
    account => {
      addSessionDebugLog({
        type: 'method:start',
        method: 'removeAccount',
        account: redactAccount(account),
      })
      cancelPendingTask()
      store.dispatch({
        type: 'removed-account',
        accountDid: account.did,
      })
      addSessionDebugLog({
        type: 'method:end',
        method: 'removeAccount',
        account: redactAccount(account),
      })
    },
    [store, cancelPendingTask],
  )
  useEffect(() => {
    return persisted.onUpdate('session', nextSession => {
      const synced = nextSession
      addSessionDebugLog({
        type: 'persisted:receive',
        data: redactPersistedSession(synced),
      })
      store.dispatch({
        type: 'synced-accounts',
        syncedAccounts: synced.accounts,
        syncedCurrentDid: synced.currentAccount?.did,
      })
      const syncedAccount = synced.accounts.find(
        a => a.did === synced.currentAccount?.did,
      )
      /*
       * Cancel pending work when another tab logs out the account this tab
       * considers current. Do not cancel unrelated work between logged-out tabs.
       */
      const syncedDid =
        syncedAccount && hasSessionTokens(syncedAccount)
          ? syncedAccount.did
          : undefined
      if (
        syncedDid === undefined &&
        state.currentBundleState.did !== undefined
      ) {
        cancelPendingTask()
      }
      if (syncedAccount && hasSessionTokens(syncedAccount)) {
        if (syncedAccount.did !== state.currentBundleState.did) {
          // The leader refreshes before broadcasting, so followers receive fresh tokens.
          void adoptAccount(syncedAccount.did)
        } else {
          /*
           * PasswordSession cannot be patched in place. Rebuild from the tokens
           * the leader already refreshed, then dispose the previous bundle.
           */
          const prevBundle = state.currentBundleState.bundle as unknown as
            SessionBundle | PublicSessionBundle
          // Avoid replacing the live bundle for an unrelated account update.
          const live =
            prevBundle.session && !prevBundle.session.destroyed
              ? prevBundle.session.session
              : undefined
          if (
            live &&
            live.accessJwt === syncedAccount.accessJwt &&
            live.refreshJwt === syncedAccount.refreshJwt
          ) {
            return
          }
          const rebuilt = createSessionBundleFromStoredAccount(
            syncedAccount,
            onSessionChange,
            newBundle => {
              const current = store.getState()
              const latestAccount = current.accounts.find(
                account => account.did === syncedAccount.did,
              )
              const isCurrent =
                current.currentBundleState.bundle === prevBundle &&
                latestAccount?.accessJwt === syncedAccount.accessJwt &&
                latestAccount?.refreshJwt === syncedAccount.refreshJwt
              if (isCurrent) {
                addSessionDebugLog({
                  type: 'bundle:patch',
                  bundleId: getBundleId(newBundle),
                  prevSession: redactSessionData(
                    prevBundle.session && !prevBundle.session.destroyed
                      ? prevBundle.session.session
                      : undefined,
                  ),
                  nextSession: redactSessionData(newBundle.session.session),
                })
              }
              return isCurrent
            },
          )
          if (!rebuilt) {
            return
          }
          const {bundle: newBundle, account: newAccount} = rebuilt
          store.dispatch({
            type: 'replaced-current-bundle',
            newBundle,
            newAccount,
          })
        }
      }
    })
  }, [store, state, adoptAccount, onSessionChange, cancelPendingTask])

  const stateContext = useMemo(
    () => ({
      accounts: state.accounts,
      currentAccount: state.accounts.find(
        a => a.did === state.currentBundleState.did,
      ),
      hasSession: !!state.currentBundleState.did,
    }),
    [state],
  )

  const api = useMemo(
    () => ({
      createAccount,
      login,
      logoutCurrentAccount,
      logoutEveryAccount,
      resumeSession,
      removeAccount,
      partialRefreshSession,
      refreshSession,
      getAccountClients,
      getCurrentAccountDid,
    }),
    [
      createAccount,
      login,
      logoutCurrentAccount,
      logoutEveryAccount,
      resumeSession,
      removeAccount,
      partialRefreshSession,
      refreshSession,
      getAccountClients,
      getCurrentAccountDid,
    ],
  )

  const bundle = state.currentBundleState.bundle as unknown as
    SessionBundle | PublicSessionBundle

  useEffect(() => {
    if (!__DEV__ || !IS_WEB) return
    // @ts-expect-error window type is not declared, debug only
    window.bundle = bundle
  }, [bundle])

  /*
   * Disposal is deferred to this post-commit effect deliberately: components may
   * still render against the outgoing bundle during the commit that swaps it, so
   * disabling its session inline would pull the transport out from under them.
   * It was already retired in the dispatch that replaced it, so it cannot
   * refresh in that window. A refresh it had already sent is still reported,
   * and kept by the reducer as for any replaced bundle; until it is answered,
   * the bundle stays tracked in `refreshes`, so that nothing else spends or
   * revokes the token it is spending. Every bundle replaced since the last
   * commit is disposed, including one replaced again before it was rendered.
   */
  useEffect(() => {
    for (const replaced of store.takeReplacedBundles(bundle)) {
      addSessionDebugLog({
        type: 'bundle:switch',
        prevBundleId: getBundleId(replaced),
        nextBundleId: getBundleId(bundle),
      })
      disposeBundle(replaced)
    }
  }, [store, bundle])

  return (
    <BundleContext.Provider value={bundle}>
      <StateContext.Provider value={stateContext}>
        <ApiContext.Provider value={api}>
          <AnalyticsContext
            metadata={utils.useMeta({
              session: utils.accountToSessionMetadata(
                stateContext.currentAccount,
              ),
            })}>
            {children}
          </AnalyticsContext>
        </ApiContext.Provider>
      </StateContext.Provider>
    </BundleContext.Provider>
  )
}

function useOneTaskAtATime() {
  const abortController = useRef<AbortController | null>(null)
  const cancelPendingTask = useCallback(() => {
    if (abortController.current) {
      abortController.current.abort()
    }
    abortController.current = new AbortController()
    return abortController.current.signal
  }, [])
  return cancelPendingTask
}

export function useSession() {
  return useContext(StateContext)
}

export function useSessionApi() {
  return useContext(ApiContext)
}

export function useRequireAuth() {
  const {hasSession} = useSession()
  const closeAll = useCloseAllActiveElements()
  const {signinDialogControl} = useGlobalDialogsControlContext()

  return useCallback(
    (fn: () => unknown) => {
      if (hasSession) {
        fn()
      } else {
        closeAll()
        signinDialogControl.open()
      }
    },
    [hasSession, signinDialogControl, closeAll],
  )
}

/**
 * Client for appview reads. Logged out, this is the bundle's public client,
 * which dispatches unauthenticated against the public appview.
 */
export function useAppviewClient(): Client {
  const bundle = useContext(BundleContext)
  if (!bundle) {
    throw Error('useAppviewClient() must be below <SessionProvider>.')
  }
  return bundle.appviewClient
}

/**
 * Client for account-host requests. It shares the active session's auth
 * lifecycle but sets no proxy or labeler headers, so calls target the PDS.
 * Logged out, calls throw `NotAuthenticatedError` before network I/O. Use
 * {@link useMaybePdsClient} when the caller must branch on authentication.
 */
export function usePdsClient(): Client {
  const bundle = useContext(BundleContext)
  if (!bundle) {
    throw Error('usePdsClient() must be below <SessionProvider>.')
  }
  return bundle.pdsClient
}

/**
 * Client for `chat.bsky.*` calls. Logged-out calls throw
 * `NotAuthenticatedError`; use {@link useMaybeChatClient} to branch on auth.
 */
export function useChatClient(): Client {
  const bundle = useContext(BundleContext)
  if (!bundle) {
    throw Error('useChatClient() must be below <SessionProvider>.')
  }
  return bundle.chatClient
}

/**
 * Account-host client for the active session, or `null` when logged out.
 */
export function useMaybePdsClient(): Client | null {
  const bundle = useContext(BundleContext)
  return bundle?.session ? bundle.pdsClient : null
}

/**
 * Chat client for the active session, or `null` when logged out.
 */
export function useMaybeChatClient(): Client | null {
  const bundle = useContext(BundleContext)
  return bundle?.session ? bundle.chatClient : null
}

/**
 * Signed-in accounts other than the current one; see
 * {@link getOtherSignedInAccounts}.
 */
export function useOtherSignedInAccounts(): SessionAccount[] {
  const {accounts, currentAccount} = useSession()
  return getOtherSignedInAccounts(accounts, currentAccount?.did)
}

/**
 * Returns a function resolving the clients of a signed-in account, current or
 * not. Use it wherever code may act as an account other than the current one,
 * so the account is always named. See `SessionApiContext.getAccountClients`.
 */
/** See `SessionApiContext.getCurrentAccountDid`. */
export function useGetCurrentAccountDid(): () => DidString | undefined {
  return useContext(ApiContext).getCurrentAccountDid
}

export function useGetAccountClients(): (
  did: DidString,
) => Promise<AccountClients> {
  return useContext(ApiContext).getAccountClients
}

/**
 * The unauthenticated client for public appview reads.
 */
export function usePublicAppviewClient(): Client {
  return getPublicAppviewClient()
}
