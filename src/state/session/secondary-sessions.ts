import {type Client} from '@atproto/lex'
import {PasswordSession, type SessionData} from '@atproto/lex-password-session'

import {isJwtExpired} from '#/lib/jwt'
import {
  buildBundle,
  disposeBundle,
  makeSessionHooks,
  registerBundleKillSwitch,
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

/** The clients needed to act on behalf of a signed-in account. */
export type AccountClients = {
  did: string
  appviewClient: Client
  pdsClient: Client
  chatClient: Client
}

/**
 * Keeps the stored account in step with a session: either its tokens rotated,
 * or the refresh token it was using is dead.
 */
export type SecondarySessionChange =
  | {refreshedAccount: SessionAccount}
  /** Only stored tokens still equal to this one are cleared. */
  | {deadRefreshJwt: RefreshJwt}

export type OnSecondarySessionChange = (
  accountDid: string,
  change: SecondarySessionChange,
) => void

type Entry = {
  bundle: SessionBundle
  /**
   * Every refresh token this entry's session has held. A caller can pass an
   * account read before the session's latest rotation reached the store; any
   * token in here is the same session, not one rotated elsewhere.
   */
  refreshJwts: Set<RefreshJwt | undefined>
  /** The refresh token the session is using now. */
  latestRefreshJwt: RefreshJwt | undefined
}

type PendingEntry = {
  /** The stored refresh token the session is being built from. */
  refreshJwt: RefreshJwt | undefined
  promise: Promise<Entry>
}

/** Thrown when an account has no usable stored session. */
export class SecondaryAccountSignedOutError extends Error {
  constructor(did: string, options?: ErrorOptions) {
    super(`Account ${did} is not signed in`, options)
    this.name = 'SecondaryAccountSignedOutError'
  }
}

/**
 * Whether a stored account still holds a session that can act on its behalf.
 */
export function isAccountSignedIn(account: SessionAccount): boolean {
  return Boolean(account.refreshJwt) && !isJwtExpired(account.refreshJwt!)
}

/**
 * Sessions for signed-in accounts other than the current one, so a single
 * action (like, repost, ...) can be performed as that account without
 * switching to it.
 *
 * Refresh tokens are single-use, so these sessions must never diverge from the
 * stored account: every rotation is reported through `onSessionChange`, which
 * persists it, and a session is rebuilt whenever the stored refresh token no
 * longer matches the one it holds. The owner must also {@link evict} an
 * account as soon as it becomes the current one, so that only the live bundle
 * refreshes its tokens from then on.
 *
 * Unlike the live bundle, these sessions do not configure moderation, age
 * assurance or any other global state: they exist only to issue requests.
 */
export class SecondarySessionPool {
  private entries = new Map<string, Entry>()
  private pending = new Map<string, PendingEntry>()
  /**
   * Bumped on every eviction, so a session still being built when its account
   * is evicted is discarded instead of being stored.
   */
  private generations = new Map<string, number>()

  constructor(private onSessionChange: OnSecondarySessionChange) {}

  /**
   * Clients authenticated as `account`, reusing a live session when the stored
   * tokens still match it.
   */
  async getClients(account: SessionAccount): Promise<AccountClients> {
    if (!isAccountSignedIn(account)) {
      this.evict(account.did)
      const expiredRefreshJwt = refreshJwtOf(account)
      if (expiredRefreshJwt) {
        // Expired by time alone; let the stored account catch up.
        this.onSessionChange(account.did, {deadRefreshJwt: expiredRefreshJwt})
      }
      throw new SecondaryAccountSignedOutError(account.did)
    }

    const existing = this.entries.get(account.did)
    if (existing?.refreshJwts.has(refreshJwtOf(account))) {
      return toClients(account.did, existing.bundle)
    }

    let pending = this.pending.get(account.did)
    if (!pending || pending.refreshJwt !== refreshJwtOf(account)) {
      this.evict(account.did)
      const promise = this.create(account).finally(() => {
        if (this.pending.get(account.did)?.promise === promise) {
          this.pending.delete(account.did)
        }
      })
      pending = {refreshJwt: refreshJwtOf(account), promise}
      this.pending.set(account.did, pending)
    }
    const entry = await pending.promise
    return toClients(account.did, entry.bundle)
  }

  /** Dispose of an account's session, if any, without revoking it. */
  evict(did: string) {
    this.generations.set(did, this.generation(did) + 1)
    this.pending.delete(did)
    const entry = this.entries.get(did)
    if (entry) {
      this.entries.delete(did)
      disposeBundle(entry.bundle)
    }
  }

  /** Dispose of every session except those for `keepDids`. */
  evictAllExcept(keepDids: Iterable<string>) {
    const keep = new Set(keepDids)
    const dids = new Set([...this.entries.keys(), ...this.pending.keys()])
    for (const did of dids) {
      if (!keep.has(did)) {
        this.evict(did)
      }
    }
  }

  private generation(did: string) {
    return this.generations.get(did) ?? 0
  }

  private async create(account: SessionAccount): Promise<Entry> {
    const generation = this.generation(account.did)
    const isStale = () => this.generation(account.did) !== generation

    let entry!: Entry
    const hooks = makeSessionHooks({
      getBundle: () => entry.bundle,
      getDid: () => account.did,
      onSessionChange: (bundle, did, event, sessionData) =>
        this.handleSessionChange(account, bundle, did, event, sessionData),
    })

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
        const deadRefreshJwt = refreshJwtOf(account)
        if (!isStale() && deadRefreshJwt) {
          this.onSessionChange(account.did, {deadRefreshJwt})
        }
        throw new SecondaryAccountSignedOutError(account.did, {cause: e})
      }
    } else {
      session = new PasswordSession(sessionData, hooks)
    }

    const bundle = buildBundle(session, account.pdsUrl)
    registerBundleKillSwitch(bundle, hooks.kill)
    entry = {
      bundle,
      refreshJwts: new Set([
        refreshJwtOf(account),
        refreshJwtOf(session.session),
      ]),
      latestRefreshJwt: refreshJwtOf(session.session),
    }

    if (isStale()) {
      /*
       * Evicted while resuming, e.g. because the account became current. The
       * live bundle now owns its tokens, so this session must not survive or
       * report anything.
       */
      disposeBundle(bundle)
      throw new Error('Secondary session was evicted while being created')
    }

    // `resume` may have rotated the tokens while the hooks were disarmed.
    const resumedAccount = sessionDataToSessionAccount(
      session.session,
      session.session.service,
      account.pdsUrl,
    )
    if (resumedAccount && session.session.refreshJwt !== account.refreshJwt) {
      this.onSessionChange(account.did, {refreshedAccount: resumedAccount})
    }

    this.entries.set(account.did, entry)
    hooks.arm()
    return entry
  }

  private handleSessionChange(
    storedAccount: SessionAccount,
    bundle: SessionBundle,
    did: string,
    event: AtpSessionEvent,
    sessionData?: SessionData,
  ) {
    const entry = this.entries.get(did)
    if (!entry || entry.bundle !== bundle) {
      // A disposed session's late event must not touch the stored account.
      return
    }
    if (event === 'network-error') {
      return
    }
    if (event === 'update' && sessionData) {
      entry.refreshJwts.add(refreshJwtOf(sessionData))
      entry.latestRefreshJwt = refreshJwtOf(sessionData)
      const refreshedAccount = sessionDataToSessionAccount(
        sessionData,
        sessionData.service,
        storedAccount.pdsUrl,
      )
      if (refreshedAccount) {
        this.onSessionChange(did, {refreshedAccount})
      }
    } else if (event === 'expired') {
      this.evict(did)
      const deadRefreshJwt =
        (sessionData && refreshJwtOf(sessionData)) ?? entry.latestRefreshJwt
      if (deadRefreshJwt) {
        this.onSessionChange(did, {deadRefreshJwt})
      }
    }
  }
}

export function toClients(did: string, bundle: SessionBundle): AccountClients {
  return {
    did,
    appviewClient: bundle.appviewClient,
    pdsClient: bundle.pdsClient,
    chatClient: bundle.chatClient,
  }
}
