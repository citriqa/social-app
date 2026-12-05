import {type Client} from '@atproto/lex'
import {
  PasswordSession,
  type PasswordSessionOptions,
  type SessionData,
} from '@atproto/lex-password-session'

import {PUBLIC_BSKY_SERVICE} from '#/lib/constants'
import {canParseUrl} from '#/lib/strings/url-helpers'
import {logger} from '#/logger'
import {prefetchAgeAssuranceServerData} from '#/ageAssurance/data'
import {features} from '#/analytics'
import {
  buildAppviewClient,
  buildChatClient,
  buildPdsClient,
  getPublicAppviewClient,
  getUnauthenticatedThrowingClient,
  routeSessionToPds,
} from './clients'
import {
  createSessionDiagnostics,
  reportSessionFailure,
  type SessionFailureContext,
} from './diagnostics'
import {addSessionErrorLog} from './logging'
import {
  configureModerationForAccount,
  configureModerationForGuest,
} from './moderation'
import {networkAwareFetch} from './network'
import {
  isSessionExpired,
  sessionAccountToSessionData,
  sessionDataToSessionAccount,
} from './session-data'
import {type AtpSessionEvent, type SessionAccount} from './types'

export {networkAwareFetch} from './network'
export {
  isSignupQueued,
  sessionAccountToSessionData,
  sessionDataToSessionAccount,
} from './session-data'
export type {AtpSessionEvent} from './types'

/**
 * The service the bundle authenticated against.
 *
 * `PasswordSession`'s getters throw once the session is destroyed, so the read
 * is guarded and falls back to the public service.
 */
function deriveServiceUrl(session: PasswordSession | null): URL {
  return new URL(
    session && !session.destroyed
      ? session.session.service
      : PUBLIC_BSKY_SERVICE,
  )
}

/** The three clients over one `PasswordSession`, the bundle's sole auth core. */
export type SessionBundle = {
  session: PasswordSession
  appviewClient: Client
  pdsClient: Client
  chatClient: Client
  readonly service: URL
}

/**
 * What other sessions of an account need to know about one session's token
 * refreshes, so that they never refresh a token it is still spending. See
 * {@link makeSessionHooks}.
 */
export type RefreshActivity = {
  /** The last rotation the session made, if any. */
  lastRotation: () => Rotation | undefined
  /**
   * Resolves once no refresh the session sent is still unanswered, with the
   * last rotation it made.
   */
  settled: () => Promise<Rotation | undefined>
  /**
   * Whether the session can never refresh again and has no refresh in flight:
   * it was disposed or its server session ended, and every refresh it sent has
   * been answered.
   */
  isFinished: () => boolean
}

/**
 * `PasswordSession` exposes no local (logout-free) destroy, so disposal is
 * implemented by disabling its injected fetch and hooks. Keep that lifecycle
 * state private and tied to bundle identity.
 */
type BundleLifecycle = RefreshActivity & {
  kill: () => void
  retire: () => void
}

const bundleLifecycles = new WeakMap<SessionBundle, BundleLifecycle>()

/**
 * Register the lifecycle closures used by {@link disposeBundle},
 * {@link retireBundle} and {@link bundleRefreshActivity}: the hooks returned
 * by {@link makeSessionHooks}, kept as they are so that the bundle's
 * {@link RefreshActivity} is the same object as its hooks'.
 *
 * Killing the hooks is the whole of disposal now: the clients hold no state of
 * their own, and every request they make goes through the session's injected
 * fetch, which the kill switch disables.
 */
export function registerBundleLifecycle(
  bundle: SessionBundle,
  lifecycle: BundleLifecycle,
) {
  bundleLifecycles.set(bundle, lifecycle)
}

/**
 * Build the three clients over a session.
 *
 * `storedPdsUrl` pins PDS routing for requests made before a refresh has
 * delivered a didDoc - see {@link routeSessionToPds}, which explains why the
 * session's own routing is not sufficient in that window. With no stored url
 * there is nothing better to pin to, so the clients go straight over the
 * session and it resolves them against its own service.
 */
export function buildBundle(
  session: PasswordSession,
  storedPdsUrl?: string,
): SessionBundle {
  /*
   * The stored url is persisted data and may be malformed (legacy writes,
   * corruption). `routeSessionToPds` feeds it to `new URL()` on every request,
   * so an invalid value would throw from every client call; discard it here
   * and let the session route against its own service instead.
   */
  const agent =
    storedPdsUrl && canParseUrl(storedPdsUrl)
      ? routeSessionToPds(session, storedPdsUrl)
      : session
  return {
    session,
    appviewClient: buildAppviewClient(agent),
    pdsClient: buildPdsClient(agent),
    chatClient: buildChatClient(agent),
    get service() {
      return deriveServiceUrl(session)
    },
  }
}

/**
 * PasswordSession delivers `sessionData` before updating its live getter. The
 * provider uses that payload for rotated tokens and expiry rescue.
 */
export type OnSessionChange = (
  bundle: SessionBundle,
  did: string,
  event: AtpSessionEvent,
  sessionData?: SessionData,
) => void

/** Whether a request is a token refresh, which consumes the refresh token. */
function isRefreshRequest(input: string | URL | Request) {
  const url =
    typeof input === 'string' ? input : 'url' in input ? input.url : input.href
  return url.split('?')[0].endsWith('/xrpc/com.atproto.server.refreshSession')
}

/** The refresh token a refresh request presents, and so consumes. */
function presentedRefreshJwt(
  input: string | URL | Request,
  init: RequestInit | undefined,
) {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  )
  return headers.get('authorization')?.replace(/^Bearer /, '') || undefined
}

/** A refresh a session completed: the token it consumed, and its result. */
export type Rotation = {
  consumedRefreshJwt: string
  sessionData: SessionData
}

/**
 * Hooks stay inert during initial session preparation. `kill()` disables the
 * injected fetch so a disposed session cannot start a refresh, and drops every
 * later event except the result of a refresh that was already in flight.
 * `retire()` refuses only refresh requests and drops the same events, so a
 * session whose tokens now belong to another session can finish requests made
 * with its access token, but can never again rotate its tokens; a refresh it
 * already sent is reported like a disposed session's.
 *
 * `settled()` resolves once no refresh the session sent is still unanswered,
 * with the last rotation it made (see `lastRotation()`), so the tokens it may
 * have rotated to can be found after it was disposed. `isFinished()` tells
 * when that can no longer change: the session was killed or its server
 * session ended, and nothing it sent is unanswered. Together they are the
 * session's {@link RefreshActivity}.
 */
export function makeSessionHooks({
  onSessionChange,
  getBundle,
  getDid,
}: {
  onSessionChange: OnSessionChange
  /** Deferred: hooks are created before the bundle exists. */
  getBundle: () => SessionBundle
  /** Deferred: hooks are created before the bundle exists. */
  getDid: () => string
}) {
  let armed = false
  let killed = false
  let retired = false
  /** The server ended the session, so it can never refresh again. */
  let deleted = false
  /*
   * PasswordSession sends one refresh at a time, and answers each through
   * exactly one of the hooks below.
   */
  let refreshInFlight: {consumedRefreshJwt: string | undefined} | undefined
  let lastRotation: Rotation | undefined
  let settledWaiters: (() => void)[] = []
  const endRefresh = (sessionData?: SessionData) => {
    if (!refreshInFlight) {
      return
    }
    const {consumedRefreshJwt} = refreshInFlight
    refreshInFlight = undefined
    if (sessionData && consumedRefreshJwt) {
      lastRotation = {consumedRefreshJwt, sessionData}
    }
    const waiters = settledWaiters
    settledWaiters = []
    for (const resolve of waiters) {
      resolve()
    }
  }
  const dispatch = (event: AtpSessionEvent, sessionData?: SessionData) => {
    /*
     * A refresh that was in flight when the session was killed or retired has
     * rotated the tokens on the server all the same, which spends the stored
     * refresh token. Its 'update' still goes out so the rotated tokens can be
     * kept.
     */
    if (!armed || ((killed || retired) && event !== 'update')) {
      return
    }
    /*
     * A hook must never throw. PasswordSession awaits its hooks inside the
     * assignment to its internal session promise, so a synchronous throw here
     * leaves that promise permanently rejected: every later request fails, and
     * because the session is never marked destroyed, disposeBundle cannot even
     * see that the bundle is dead. The dispatch path reaches reducer side
     * effects and event emitters, so treat it as capable of throwing.
     */
    try {
      const did = getDid()
      onSessionChange(getBundle(), did, event, sessionData)
      if (event !== 'update') {
        addSessionErrorLog(did, event)
      }
    } catch (e) {
      logger.error(e instanceof Error ? e : String(e), {
        message: `session: onSessionChange threw for a '${event}' event`,
      })
    }
  }
  const diagnostics = createSessionDiagnostics(networkAwareFetch)
  const hooks: PasswordSessionOptions = {
    fetch: (input, init) => {
      if (killed) {
        throw new Error('session disposed')
      }
      if (isRefreshRequest(input)) {
        if (retired) {
          /*
           * Fails the refresh as a transient error: the session keeps its
           * tokens, and the request that wanted the refresh gets its original
           * response.
           */
          throw new Error('session retired')
        }
        refreshInFlight = {consumedRefreshJwt: presentedRefreshJwt(input, init)}
      }
      return diagnostics.fetch(input, init)
    },
    onUpdated(data) {
      /*
       * A refresh answered with another account's session. PasswordSession
       * adopts it once this hook returns, and retries the request that wanted
       * the refresh with its access token, so the session is killed now: no
       * request may go out as the other account. The 'update' is still
       * dispatched for the owner to refuse.
       */
      if (data.did !== this.session.did) {
        killed = true
        if (!armed) {
          reportSessionFailure(diagnostics, {
            phase: 'initialization',
            reason: 'did-mismatch',
          })
        }
      }
      dispatch('update', data)
      endRefresh(data)
    },
    onDeleted(data) {
      deleted = true
      if (!armed && !killed) {
        reportSessionFailure(diagnostics, {
          phase: 'initialization',
        })
      }
      dispatch('expired', data)
      endRefresh()
    },
    onUpdateFailure() {
      dispatch('network-error')
      endRefresh()
    },
  }
  return Object.assign(hooks, {
    arm() {
      armed = true
      diagnostics.bind(getBundle())
    },
    kill() {
      killed = true
    },
    retire() {
      retired = true
    },
    lastRotation() {
      return lastRotation
    },
    settled(): Promise<Rotation | undefined> {
      if (!refreshInFlight) {
        return Promise.resolve(lastRotation)
      }
      return new Promise(resolve => {
        settledWaiters.push(() => resolve(lastRotation))
      })
    },
    isFinished() {
      return (killed || deleted) && !refreshInFlight
    },
    /** Send the session-failure diagnostic for this session. */
    reportFailure(context: SessionFailureContext) {
      reportSessionFailure(diagnostics, context)
    },
  })
}

/** The clients exposed while logged out. */
export type PublicSessionBundle = {
  session: null
  appviewClient: Client
  pdsClient: Client
  chatClient: Client
  readonly service: URL
}

/**
 * Build the logged-out bundle.
 *
 * `configureModerationForGuest` is what populates the global
 * `Client.appLabelers` that {@link getPublicAppviewClient} reads for its labeler
 * header, so it must run before the public client's first request. There is no
 * agent stamping that header any more, which makes this call load-bearing rather
 * than test-only: without it a logged-out read would carry no moderation
 * authorities at all.
 *
 * The write surfaces get the throwing client rather than a public one, so an
 * unauthenticated write fails legibly instead of 4xx-ing against public
 * infrastructure.
 */
export function createPublicSessionBundle(): PublicSessionBundle {
  configureModerationForGuest()
  return {
    session: null,
    appviewClient: getPublicAppviewClient(),
    pdsClient: getUnauthenticatedThrowingClient(),
    chatClient: getUnauthenticatedThrowingClient(),
    service: new URL(PUBLIC_BSKY_SERVICE),
  }
}

/**
 * Run the prepare tail shared by the asynchronous factories.
 *
 * Preparation does real network work, so it can both reject and - when a
 * request gets a 401 and the session's own refresh then fails definitively -
 * destroy the session underneath us.
 *
 * A session destroyed during preparation is fatal rather than recoverable. The
 * hooks are still disarmed at that point, so the session's `expired` event was
 * swallowed and nothing will ever tell the reducer to log the account out;
 * returning the bundle anyway would leave the app looking signed in over a
 * session that can only make unauthenticated requests. Failing instead matches
 * what `CredentialSession.resumeSession` did on a revoked token, and every
 * caller already handles a rejected factory. Checking `destroyed` first also
 * keeps `PasswordSession`'s `Logged out` getter throw from escaping as the
 * opaque rejection a caller would surface, so `snapshot` only ever runs against
 * a live session.
 *
 * Both failure modes dispose: the bundle is fully built by this point, and a
 * still-live session left behind would keep its refresh and dispatch paths
 * alive with nothing tracking it. (Disposal is a no-op for the destroyed case,
 * where the session already refuses to refresh - but the two paths are
 * indistinguishable to the caller, so both go through it.)
 */
export async function finishPreparation<T>(
  bundle: SessionBundle,
  preparation: Promise<unknown>,
  snapshot: () => T,
): Promise<T> {
  try {
    await preparation
    if (bundle.session.destroyed) {
      throw new Error('Session was revoked while it was being prepared')
    }
    return snapshot()
  } catch (e) {
    disposeBundle(bundle)
    throw e
  }
}

/**
 * Refuse a session that a refresh answered with another account's session:
 * `PasswordSession` adopts whatever the server returns, and a resumed account
 * must never turn into another one.
 */
function assertSessionDid(session: PasswordSession, did: string) {
  if (session.session.did !== did) {
    throw new Error('The session was resumed as another account')
  }
}

/**
 * Resume a stored account into a {@link SessionBundle}. Expired sessions take a
 * network resume; still-valid stored tokens take a synchronous no-network fast
 * path. Hooks are armed only after the prepare tail resolves.
 *
 * `onRefreshActivity` receives the session's {@link RefreshActivity} before
 * anything is sent, so that the refreshes the resume and its preparation make
 * can be waited for while the bundle is still being built.
 */
export async function createSessionBundleAndResume(
  storedAccount: SessionAccount,
  onSessionChange: OnSessionChange,
  onRefreshActivity?: (activity: RefreshActivity) => void,
): Promise<{account: SessionAccount; bundle: SessionBundle}> {
  const gates = features.refresh({strategy: 'prefer-low-latency'})
  let bundle!: SessionBundle
  const hooks = makeSessionHooks({
    onSessionChange,
    getBundle: () => bundle,
    getDid: () => storedAccount.did,
  })
  onRefreshActivity?.(hooks)

  let session: PasswordSession
  const sessionData = sessionAccountToSessionData(storedAccount)
  if (isSessionExpired(storedAccount)) {
    /*
     * The arm latch swallows resume's initial onUpdated event.
     *
     * There is deliberately no network retry here: `resume` rejects only when
     * the session is definitively invalid, and it swallows everything else -
     * a failed refresh reports through `onUpdateFailure` and resolves with the
     * stale tokens. So an offline cold start now stays signed in with dead
     * tokens (requests fail until connectivity returns) rather than throwing
     * the way the old `CredentialSession.resumeSession` did, and retrying a
     * definitive rejection would only repeat a request that cannot succeed.
     */
    session = await PasswordSession.resume(sessionData, hooks)
  } else {
    // Sync fast path: trust the stored tokens, no network.
    session = new PasswordSession(sessionData, hooks)
  }
  // A session resumed as another account was already killed by its hooks.
  assertSessionDid(session, storedAccount.did)

  bundle = buildBundle(session, storedAccount.pdsUrl)
  registerBundleLifecycle(bundle, hooks)
  // The returned account is captured again after asynchronous preparation.
  const earlyAccount =
    sessionDataToSessionAccount(
      session.session,
      session.session.service,
      storedAccount.pdsUrl,
    ) ?? storedAccount

  configureModerationForAccount(bundle, earlyAccount)
  const aa = prefetchAgeAssuranceServerData({
    appviewClient: bundle.appviewClient,
    accountClient: bundle.pdsClient,
  })

  // Preparation may auto-refresh the session while hooks are still disarmed.
  const account = await finishPreparation(
    bundle,
    Promise.all([gates, aa]),
    () => {
      assertSessionDid(session, storedAccount.did)
      return (
        sessionDataToSessionAccount(
          session.session,
          session.session.service,
          storedAccount.pdsUrl,
        ) ?? storedAccount
      )
    },
  )
  hooks.arm()
  return {account, bundle}
}

/**
 * Log in with credentials and build a {@link SessionBundle}.
 */
export async function createSessionBundleAndLogin(
  {
    service,
    identifier,
    password,
    authFactorToken,
  }: {
    service: string
    identifier: string
    password: string
    authFactorToken?: string
  },
  onSessionChange: OnSessionChange,
): Promise<{account: SessionAccount; bundle: SessionBundle}> {
  let bundle!: SessionBundle
  let accountDid = ''
  const hooks = makeSessionHooks({
    onSessionChange,
    getBundle: () => bundle,
    getDid: () => accountDid,
  })

  const session = await PasswordSession.login({
    ...hooks,
    service,
    identifier,
    password,
    authFactorToken,
    allowTakendown: true,
  })

  bundle = buildBundle(session)
  registerBundleLifecycle(bundle, hooks)
  // Seed the hook's did before it is armed.
  const earlyAccount = sessionDataToSessionAccountOrThrow(session)
  accountDid = earlyAccount.did

  const gates = features.refresh({strategy: 'prefer-fresh-gates'})
  configureModerationForAccount(bundle, earlyAccount)
  const aa = prefetchAgeAssuranceServerData({
    appviewClient: bundle.appviewClient,
    accountClient: bundle.pdsClient,
  })

  // Preparation may auto-refresh the session while hooks are still disarmed.
  const account = await finishPreparation(
    bundle,
    Promise.all([gates, aa]),
    () => sessionDataToSessionAccountOrThrow(session),
  )
  hooks.arm()
  return {account, bundle}
}

/**
 * Rebuild a bundle synchronously from stored tokens. The optional guard runs
 * after construction but before hooks are armed; rejected bundles are disposed.
 */
export function createSessionBundleFromStoredAccount(
  storedAccount: SessionAccount,
  onSessionChange: OnSessionChange,
  shouldActivate: (
    bundle: SessionBundle,
    account: SessionAccount,
  ) => boolean = () => true,
): {account: SessionAccount; bundle: SessionBundle} | undefined {
  let bundle!: SessionBundle
  const hooks = makeSessionHooks({
    onSessionChange,
    getBundle: () => bundle,
    getDid: () => storedAccount.did,
  })
  const session = new PasswordSession(
    sessionAccountToSessionData(storedAccount),
    hooks,
  )
  bundle = buildBundle(session, storedAccount.pdsUrl)
  registerBundleLifecycle(bundle, hooks)
  configureModerationForAccount(bundle, storedAccount)

  const account = session.destroyed
    ? storedAccount
    : (sessionDataToSessionAccount(
        session.session,
        session.session.service,
        storedAccount.pdsUrl,
      ) ?? storedAccount)
  if (!shouldActivate(bundle, account)) {
    disposeBundle(bundle)
    return undefined
  }
  hooks.arm()
  return {account, bundle}
}

export function sessionDataToSessionAccountOrThrow(
  session: PasswordSession,
): SessionAccount {
  const account = sessionDataToSessionAccount(
    session.session,
    session.session.service,
  )
  if (!account) {
    throw Error('Expected an active session')
  }
  return account
}

/**
 * Disable a replaced bundle without revoking its server session. PasswordSession
 * has no local destroy operation, so the registered lifecycle closure disables
 * its fetch and hooks instead (see {@link makeSessionHooks}).
 */
export function disposeBundle(bundle: SessionBundle | PublicSessionBundle) {
  const session = bundle.session
  if (!session || session.destroyed) {
    return
  }
  bundleLifecycles.get(bundle)?.kill()
}

/**
 * Stop a bundle from refreshing its tokens, once they belong to another
 * session, while requests made with its access token still go out. Only the
 * result of a refresh already in flight is still reported. See
 * {@link makeSessionHooks}. A retired bundle still has to be disposed.
 */
export function retireBundle(bundle: SessionBundle | PublicSessionBundle) {
  const session = bundle.session
  if (!session || session.destroyed) {
    return
  }
  bundleLifecycles.get(bundle)?.retire()
}

/**
 * The bundle's {@link RefreshActivity}, if it was built over session hooks.
 */
export function bundleRefreshActivity(
  bundle: SessionBundle | PublicSessionBundle,
): RefreshActivity | undefined {
  return bundle.session ? bundleLifecycles.get(bundle) : undefined
}
