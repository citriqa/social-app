import {type Client} from '@atproto/lex'
import {PasswordSession, type SessionData} from '@atproto/lex-password-session'
import {type DidString} from '@atproto/syntax'

import {type SessionFailureContext} from './diagnostics'
import {configureLabelersForAccount} from './moderation'
import {getOtherAccountDid} from './other-account'
import {applyRotations, type RefreshesInFlight} from './refreshes-in-flight'
import {
  buildBundle,
  disposeBundle,
  makeSessionHooks,
  registerBundleLifecycle,
  type SessionBundle,
} from './session-core'
import {
  isSessionExpired,
  sessionAccountToSessionData,
  sessionDataToSessionAccount,
} from './session-data'
import {
  type AtpSessionEvent,
  type RefreshJwt,
  refreshJwtOf,
  type SessionAccount,
} from './types'

/** The clients that act on behalf of one signed-in account. */
export type AccountClients = {
  did: DidString
  appviewClient: Client
  pdsClient: Client
  chatClient: Client
}

export function toAccountClients(
  did: DidString,
  bundle: Pick<SessionBundle, 'appviewClient' | 'pdsClient' | 'chatClient'>,
): AccountClients {
  return {
    did,
    appviewClient: bundle.appviewClient,
    pdsClient: bundle.pdsClient,
    chatClient: bundle.chatClient,
  }
}

/**
 * What a secondary session reports about its account's stored tokens. Each
 * report names the refresh token it is about, and is applied only while the
 * stored refresh token is still that one: a report that lost a race with a
 * sign-out, a switch to the account, or a rotation in another tab changes
 * nothing.
 */
export type SecondarySessionChange =
  | {
      /** The session's data changed, usually because it rotated its tokens. */
      type: 'updated'
      previousRefreshJwt: RefreshJwt
      account: SessionAccount
    }
  | {
      /**
       * A refresh that was already in flight when the session was retired or
       * discarded rotated the tokens on the server all the same. Stored like a
       * replaced live bundle's refresh: only while the account still holds the
       * token it consumed, whether or not the account is current by then.
       */
      type: 'rotated-in-flight'
      previousRefreshJwt: RefreshJwt
      account: SessionAccount
    }
  | {
      /** The server rejected this refresh token. */
      type: 'expired'
      refreshJwt: RefreshJwt
      /**
       * Sends the session-failure diagnostic, for a session that expired
       * while running. The owner sends it unless it adopts a newer stored
       * generation, as for the live bundle. Absent for a session that failed
       * to resume, which reports that itself.
       */
      reportFailure?: (context: SessionFailureContext) => void
    }

export type OnSecondarySessionChange = (
  accountDid: DidString,
  change: SecondarySessionChange,
) => void

type Entry = {
  bundle: SessionBundle
  /** Stops the session refreshing, see {@link makeSessionHooks}. */
  retire: () => void
  /** Sends the session-failure diagnostic for this session. */
  reportFailure: ReturnType<typeof makeSessionHooks>['reportFailure']
  /**
   * Every refresh token this session has held. A caller may hold an account
   * read before the session's latest rotation reached the store; any token in
   * here is this session's own, not one rotated elsewhere.
   */
  refreshJwts: Set<RefreshJwt>
  /** The refresh token the session is using now. */
  latestRefreshJwt: RefreshJwt
  /**
   * The account as this session last reported it, or as it was stored when
   * the session was built if it has reported nothing since.
   */
  account: SessionAccount
}

type PendingEntry = {
  /** The stored refresh token the session is being built from. */
  refreshJwt: RefreshJwt
  promise: Promise<Entry>
}

type RetiredSession = {
  did: string
  bundle: SessionBundle
  timer: ReturnType<typeof setTimeout>
}

type Handoff = {
  /** How many hand-offs of the account are in progress. */
  count: number
  /** Settles once the last of them has ended. */
  ended: Promise<void>
  end: () => void
}

/**
 * How long a retired session stays usable for requests already holding its
 * clients. A retired session cannot refresh, so this only bounds how long an
 * action may keep going with the access token it started with.
 */
export const RETIRED_SESSION_LIFETIME_MS = 10 * 60 * 1000

/**
 * Thrown when an account has no usable stored session. The message names no
 * account, since these errors are logged; the account is on {@link did}.
 */
export class SecondaryAccountSignedOutError extends Error {
  /** The account that is not signed in. */
  readonly did: string

  constructor(did: string, options?: ErrorOptions) {
    super('The account is not signed in', options)
    this.name = 'SecondaryAccountSignedOutError'
    this.did = did
  }
}

/**
 * Thrown when the tokens a session was being built from stopped being the
 * pool's to use before it was ready: the account became current, or its stored
 * tokens were replaced. The caller should read the stored account again and
 * retry. It extends {@link SecondaryAccountSignedOutError} so that a caller
 * which gives up reports it as an expected condition rather than a failure.
 */
export class SecondarySessionEvictedError extends SecondaryAccountSignedOutError {
  constructor(did: string, options?: ErrorOptions) {
    super(did, options)
    this.message =
      'The session of the account was replaced while it was being created'
    this.name = 'SecondarySessionEvictedError'
  }
}

/**
 * Sessions for signed-in accounts other than the current one, so a single
 * action (like, repost, post, ...) can be taken as that account without
 * switching to it.
 *
 * The stored account stays the source of truth for its tokens. Every change a
 * session makes is reported through `onSessionChange` for the owner to store,
 * and the owner calls {@link sync} on every change to the stored accounts, so a
 * session is dropped the moment its account signs out, is removed, becomes the
 * current account or has its tokens replaced from elsewhere. Every session is
 * tracked in the owner's {@link RefreshesInFlight}, and a session is built from
 * the newest tokens another session of its account, here or elsewhere in the
 * tab (such as a live bundle that was just replaced), already rotated to. One
 * whose refresh is still in flight is not waited for, so it may spend the same
 * token; as across tabs, the server accepts a just-replaced token for a grace
 * period, and the owner recovers from the newest stored tokens when a refresh
 * is rejected.
 *
 * A stored token this session held before its latest rotation is not a
 * replacement but a step back, e.g. a tab still running an older version of
 * the app persisting the accounts before it heard of the rotation. The session
 * is kept, and reports its tokens again so the stored account catches up;
 * otherwise its later rotations, which each name the token they replace, would
 * no longer match the stored one.
 *
 * A session dropped because its tokens now belong to another session (the
 * account became current, or its tokens were rotated elsewhere) is retired
 * rather than disposed: an action already holding its clients can finish its
 * requests with the session's access token, but the session can no longer
 * refresh. It is disposed once its account signs out, or after
 * {@link RETIRED_SESSION_LIFETIME_MS}. A session whose account signed out is
 * disposed at once.
 *
 * A refresh a session had already sent when it was retired, discarded or
 * disposed still rotates the tokens on the server, which spends the stored
 * token. Its result is reported as `rotated-in-flight`, which the owner stores
 * only while the account still holds the token it consumed, as it does for a
 * replaced live bundle. A sign-out of the account waits for such refreshes
 * through {@link RefreshesInFlight}.
 *
 * A refresh answered with another account's session is never adopted: the
 * session is disposed, the failure is reported without identifiers, and the
 * change is passed on for the owner to refuse, as for the live bundle.
 *
 * A session is set up like the live bundle minus its global state: it sends the
 * account's own labeler subscriptions, but configures no app-wide moderation or
 * age assurance.
 */
export class SecondarySessionPool {
  private entries = new Map<string, Entry>()
  private pending = new Map<string, PendingEntry>()
  private retired = new Set<RetiredSession>()
  /** Accounts being handed to the live bundle, see {@link handOff}. */
  private handoffs = new Map<string, Handoff>()
  /**
   * Bumped whenever an account's session is dropped, so a session still being
   * built at that point is discarded instead of being stored.
   */
  private generations = new Map<string, number>()

  constructor(
    private onSessionChange: OnSecondarySessionChange,
    /** Where this pool's sessions are tracked, and others' rotations found. */
    private refreshes: RefreshesInFlight,
  ) {}

  /**
   * Clients authenticated as `account`, reusing the live session when it holds
   * the stored refresh token.
   *
   * Rejects with {@link SecondarySessionEvictedError} when the session could
   * not be built from `account` because its tokens were handed elsewhere
   * meanwhile, or already spent by a refresh another session of the account
   * made; while the account is being handed to the live bundle, that happens
   * only once the hand-off has ended.
   */
  async getClients(account: SessionAccount): Promise<AccountClients> {
    const refreshJwt = refreshJwtOf(account)
    if (!refreshJwt) {
      throw new SecondaryAccountSignedOutError(account.did)
    }

    const handoff = this.handoffs.get(account.did)
    if (handoff) {
      await handoff.ended
      throw new SecondarySessionEvictedError(account.did)
    }

    const existing = this.entries.get(account.did)
    if (existing?.refreshJwts.has(refreshJwt)) {
      return toAccountClients(account.did, existing.bundle)
    }

    let pending = this.pending.get(account.did)
    if (!pending || pending.refreshJwt !== refreshJwt) {
      // The stored tokens were replaced from elsewhere.
      this.retire(account.did)
      const promise = this.create(account, refreshJwt).finally(() => {
        if (this.pending.get(account.did)?.promise === promise) {
          this.pending.delete(account.did)
        }
      })
      pending = {refreshJwt, promise}
      this.pending.set(account.did, pending)
    }
    const entry = await pending.promise
    return toAccountClients(account.did, entry.bundle)
  }

  /**
   * Bring the pool in line with the stored `accounts`. Every session of an
   * account missing from them or signed out is disposed. The session of the
   * current account, and one that never held its account's stored refresh
   * token, is retired. A session whose account was stored with a token it has
   * since rotated reports its current tokens again.
   */
  sync(accounts: readonly SessionAccount[], currentDid: string | undefined) {
    const dids = new Set([
      ...this.entries.keys(),
      ...this.pending.keys(),
      ...[...this.retired].map(r => r.did),
    ])
    for (const did of dids) {
      const account = accounts.find(a => a.did === did)
      const refreshJwt = account && refreshJwtOf(account)
      const entry = this.entries.get(did)
      const pending = this.pending.get(did)
      if (!refreshJwt) {
        this.evict(did)
      } else if (
        !getOtherAccountDid(did, currentDid) ||
        (entry && !entry.refreshJwts.has(refreshJwt)) ||
        (pending && pending.refreshJwt !== refreshJwt)
      ) {
        this.retire(did)
      } else if (entry && refreshJwt !== entry.latestRefreshJwt) {
        this.restoreStoredTokens(did, entry, refreshJwt)
      }
    }
  }

  /**
   * Mark an account as being handed to the live bundle, which takes over its
   * stored tokens. Its session is retired, and none is built for it until every
   * hand-off has ended: callers asking meanwhile wait for that, then get a
   * {@link SecondarySessionEvictedError} to retry against the outcome. The
   * returned function ends the hand-off and must be called however the
   * hand-off ends; calling it again does nothing.
   */
  handOff(did: string): () => void {
    this.retire(did)
    let handoff = this.handoffs.get(did)
    if (!handoff) {
      let end!: () => void
      const ended = new Promise<void>(resolve => {
        end = resolve
      })
      handoff = {count: 0, ended, end}
      this.handoffs.set(did, handoff)
    }
    const current = handoff
    current.count++
    let done = false
    return () => {
      if (done) {
        return
      }
      done = true
      current.count--
      if (current.count === 0) {
        this.handoffs.delete(did)
        current.end()
      }
    }
  }

  /**
   * Dispose of every session of an account, retired ones included, without
   * revoking them.
   */
  evict(did: string) {
    this.retire(did)
    for (const retired of this.retired) {
      if (retired.did === did) {
        this.disposeRetired(retired)
      }
    }
  }

  /** Dispose of every session. */
  evictAll() {
    for (const did of new Set([
      ...this.entries.keys(),
      ...this.pending.keys(),
      ...[...this.retired].map(r => r.did),
    ])) {
      this.evict(did)
    }
  }

  /**
   * Stop using an account's session, if any, while letting requests made with
   * its clients finish: it can no longer refresh, only report a refresh it
   * had already sent, and is disposed later. A session still being built is
   * discarded instead.
   */
  private retire(did: string) {
    this.generations.set(did, this.generation(did) + 1)
    // A session being built notices, and is discarded once its resume settles.
    this.pending.delete(did)
    const entry = this.entries.get(did)
    if (!entry) {
      return
    }
    this.entries.delete(did)
    entry.retire()
    const retired: RetiredSession = {
      did,
      bundle: entry.bundle,
      timer: setTimeout(
        () => this.disposeRetired(retired),
        RETIRED_SESSION_LIFETIME_MS,
      ),
    }
    this.retired.add(retired)
  }

  /**
   * Report the session's tokens again, naming the older token of its own that
   * the account was stored with. Deferred so that it never dispatches from
   * within the store change that triggered it, and dropped if the session was
   * retired by then, e.g. by a switch to the account that store change set
   * off. The owner still drops it if the stored token has changed again.
   */
  private restoreStoredTokens(
    did: string,
    entry: Entry,
    storedRefreshJwt: RefreshJwt,
  ) {
    queueMicrotask(() => {
      if (
        this.entries.get(did) !== entry ||
        refreshJwtOf(entry.account) !== entry.latestRefreshJwt
      ) {
        return
      }
      this.onSessionChange(entry.account.did, {
        type: 'updated',
        previousRefreshJwt: storedRefreshJwt,
        account: entry.account,
      })
    })
  }

  private disposeRetired(retired: RetiredSession) {
    clearTimeout(retired.timer)
    this.retired.delete(retired)
    disposeBundle(retired.bundle)
  }

  private generation(did: string) {
    return this.generations.get(did) ?? 0
  }

  private create(
    account: SessionAccount,
    refreshJwt: RefreshJwt,
  ): Promise<Entry> {
    let entry!: Entry
    const hooks = makeSessionHooks({
      getBundle: () => entry.bundle,
      getDid: () => account.did,
      onSessionChange: (_bundle, _did, event, sessionData) =>
        this.handleSessionChange(account, entry, event, sessionData),
    })
    return this.build(account, refreshJwt, hooks, created => {
      entry = created
    })
  }

  private async build(
    account: SessionAccount,
    refreshJwt: RefreshJwt,
    hooks: ReturnType<typeof makeSessionHooks>,
    setEntry: (entry: Entry) => void,
  ): Promise<Entry> {
    const did = account.did
    const generation = this.generation(did)
    const isStale = () => this.generation(did) !== generation

    /*
     * Another session of the account may already have spent the stored token,
     * e.g. the live bundle it was current with, or a session of this pool that
     * was retired or discarded. Its result reaches the stored account, so the
     * caller retries from there. A refresh still in flight is not waited for,
     * see `RefreshesInFlight`.
     */
    if (
      applyRotations(account, this.refreshes.rotations(did)).refreshJwt !==
      refreshJwt
    ) {
      throw new SecondarySessionEvictedError(did)
    }
    this.refreshes.track(did, hooks)

    const sessionData = sessionAccountToSessionData(account)
    let session: PasswordSession
    if (isSessionExpired(account)) {
      try {
        session = await PasswordSession.resume(sessionData, hooks)
      } catch (e) {
        /*
         * `resume` swallows transient failures and rejects only when the
         * session is definitively invalid, so the stored tokens are dead.
         */
        if (isStale()) {
          throw new SecondarySessionEvictedError(did, {cause: e})
        }
        this.onSessionChange(did, {type: 'expired', refreshJwt})
        throw new SecondaryAccountSignedOutError(did, {cause: e})
      }
    } else {
      session = new PasswordSession(sessionData, hooks)
    }

    const bundle = buildBundle(session, account.pdsUrl)
    registerBundleLifecycle(bundle, hooks)

    const sessionRefreshJwt = refreshJwtOf(session.session)
    const resumedAccount =
      sessionRefreshJwt !== refreshJwt
        ? sessionDataToSessionAccount(
            session.session,
            session.session.service,
            account.pdsUrl,
          )
        : undefined
    if (isStale()) {
      /*
       * Dropped while resuming, e.g. because the account became current. Its
       * tokens are no longer this pool's, so this session must not survive.
       * The refresh `resume` made spent the stored token all the same, so its
       * result is reported like that of a retired session's refresh.
       */
      disposeBundle(bundle)
      if (resumedAccount && session.session.did === did) {
        this.onSessionChange(did, {
          type: 'rotated-in-flight',
          previousRefreshJwt: refreshJwt,
          account: resumedAccount,
        })
      }
      throw new SecondarySessionEvictedError(did)
    }
    if (session.session.did !== did) {
      /*
       * The refresh was answered with another account's session, which the
       * hooks killed and reported. The reducer refuses it and signs the
       * account out, as for the live bundle.
       */
      disposeBundle(bundle)
      if (resumedAccount) {
        this.onSessionChange(did, {
          type: 'updated',
          previousRefreshJwt: refreshJwt,
          account: resumedAccount,
        })
      }
      throw new SecondaryAccountSignedOutError(did)
    }
    configureLabelersForAccount(bundle, did)

    const entry: Entry = {
      bundle,
      retire: hooks.retire,
      reportFailure: hooks.reportFailure,
      refreshJwts: new Set([refreshJwt, sessionRefreshJwt]),
      latestRefreshJwt: sessionRefreshJwt,
      account: resumedAccount ?? account,
    }
    setEntry(entry)
    /*
     * Stored before the rotation below is reported, so the `sync` that report
     * triggers finds the session holding the token it just stored.
     */
    this.entries.set(did, entry)
    this.pending.delete(did)
    hooks.arm()

    // `resume` may have rotated the tokens while the hooks were disarmed.
    if (resumedAccount) {
      this.onSessionChange(did, {
        type: 'updated',
        previousRefreshJwt: refreshJwt,
        account: resumedAccount,
      })
    }
    return entry
  }

  private handleSessionChange(
    storedAccount: SessionAccount,
    entry: Entry,
    event: AtpSessionEvent,
    sessionData?: SessionData,
  ) {
    const did = storedAccount.did
    if (this.entries.get(did) !== entry) {
      /*
       * A retired or disposed session's hooks only deliver the result of a
       * refresh that was already in flight. It rotated the tokens on the server
       * all the same, so it is reported for the owner to keep while the stored
       * token is still the one it consumed. Anything else must not touch the
       * stored account, and neither must a session for another account.
       */
      if (event !== 'update' || !sessionData || sessionData.did !== did) {
        return
      }
      const previousRefreshJwt = entry.latestRefreshJwt
      entry.latestRefreshJwt = refreshJwtOf(sessionData)
      const account = sessionDataToSessionAccount(
        sessionData,
        sessionData.service,
        storedAccount.pdsUrl,
      )
      if (account) {
        entry.account = account
        this.onSessionChange(did, {
          type: 'rotated-in-flight',
          previousRefreshJwt,
          account,
        })
      }
      return
    }
    switch (event) {
      case 'network-error':
        return
      case 'update': {
        if (!sessionData) {
          return
        }
        const previousRefreshJwt = entry.latestRefreshJwt
        if (sessionData.did !== did) {
          /*
           * The refresh was answered with another account's session. Its tokens
           * are never adopted here; the reducer refuses them and signs the
           * account out, as for the live bundle.
           */
          entry.reportFailure({phase: 'active', reason: 'did-mismatch'})
          this.evict(did)
          const foreignAccount = sessionDataToSessionAccount(
            sessionData,
            sessionData.service,
            storedAccount.pdsUrl,
          )
          if (foreignAccount) {
            this.onSessionChange(did, {
              type: 'updated',
              previousRefreshJwt,
              account: foreignAccount,
            })
          }
          return
        }
        const nextRefreshJwt = refreshJwtOf(sessionData)
        entry.refreshJwts.add(nextRefreshJwt)
        entry.latestRefreshJwt = nextRefreshJwt
        const account = sessionDataToSessionAccount(
          sessionData,
          sessionData.service,
          storedAccount.pdsUrl,
        )
        if (account) {
          entry.account = account
          this.onSessionChange(did, {
            type: 'updated',
            previousRefreshJwt,
            account,
          })
        }
        return
      }
      case 'expired': {
        const refreshJwt = sessionData
          ? refreshJwtOf(sessionData)
          : entry.latestRefreshJwt
        this.evict(did)
        this.onSessionChange(did, {
          type: 'expired',
          refreshJwt,
          reportFailure: entry.reportFailure,
        })
        return
      }
      default:
        event satisfies never
    }
  }
}
