import {type Client} from '@atproto/lex'
import {PasswordSession, type SessionData} from '@atproto/lex-password-session'
import {type DidString} from '@atproto/syntax'

import {configureLabelersForAccount} from './moderation'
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
      /** The server rejected this refresh token. */
      type: 'expired'
      refreshJwt: RefreshJwt
    }

export type OnSecondarySessionChange = (
  accountDid: DidString,
  change: SecondarySessionChange,
) => void

type Entry = {
  bundle: SessionBundle
  /**
   * Every refresh token this session has held. A caller may hold an account
   * read before the session's latest rotation reached the store; any token in
   * here is this session's own, not one rotated elsewhere.
   */
  refreshJwts: Set<RefreshJwt>
  /** The refresh token the session is using now. */
  latestRefreshJwt: RefreshJwt
}

type PendingEntry = {
  /** The stored refresh token the session is being built from. */
  refreshJwt: RefreshJwt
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
 * Sessions for signed-in accounts other than the current one, so a single
 * action (like, repost, post, ...) can be taken as that account without
 * switching to it.
 *
 * The stored account stays the source of truth for its tokens. Every change a
 * session makes is reported through `onSessionChange` for the owner to store,
 * and the owner calls {@link sync} on every change to the stored accounts, so a
 * session is dropped the moment its account signs out, is removed, becomes the
 * current account or has its tokens replaced from elsewhere. Within one tab, a
 * token is therefore only ever refreshed by one session. Across tabs that
 * cannot be ruled out, as for the live bundle; the owner recovers the same way,
 * from the newest stored tokens when a refresh is rejected.
 *
 * A session is set up like the live bundle minus its global state: it sends the
 * account's own labeler subscriptions, but configures no app-wide moderation or
 * age assurance.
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
   * Clients authenticated as `account`, reusing the live session when it holds
   * the stored refresh token.
   */
  async getClients(account: SessionAccount): Promise<AccountClients> {
    const refreshJwt = refreshJwtOf(account)
    if (!refreshJwt) {
      throw new SecondaryAccountSignedOutError(account.did)
    }

    const existing = this.entries.get(account.did)
    if (existing?.refreshJwts.has(refreshJwt)) {
      return toAccountClients(account.did, existing.bundle)
    }

    let pending = this.pending.get(account.did)
    if (!pending || pending.refreshJwt !== refreshJwt) {
      this.evict(account.did)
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
   * Drop every session that no longer matches `secondaryAccounts`, the stored
   * accounts other than the current one: those of accounts missing from it or
   * signed out, and those whose stored refresh token they never held.
   */
  sync(secondaryAccounts: readonly SessionAccount[]) {
    const dids = new Set([...this.entries.keys(), ...this.pending.keys()])
    for (const did of dids) {
      const account = secondaryAccounts.find(a => a.did === did)
      const refreshJwt = account && refreshJwtOf(account)
      const entry = this.entries.get(did)
      const pending = this.pending.get(did)
      if (
        !refreshJwt ||
        (entry && !entry.refreshJwts.has(refreshJwt)) ||
        (pending && pending.refreshJwt !== refreshJwt)
      ) {
        this.evict(did)
      }
    }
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

  /** Dispose of every session. */
  evictAll() {
    for (const did of new Set([
      ...this.entries.keys(),
      ...this.pending.keys(),
    ])) {
      this.evict(did)
    }
  }

  private generation(did: string) {
    return this.generations.get(did) ?? 0
  }

  private async create(
    account: SessionAccount,
    refreshJwt: RefreshJwt,
  ): Promise<Entry> {
    const did = account.did
    const generation = this.generation(did)
    const isStale = () => this.generation(did) !== generation

    let entry!: Entry
    const hooks = makeSessionHooks({
      getBundle: () => entry.bundle,
      getDid: () => did,
      onSessionChange: (bundle, _did, event, sessionData) =>
        this.handleSessionChange(account, bundle, event, sessionData),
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
        if (!isStale()) {
          this.onSessionChange(did, {type: 'expired', refreshJwt})
        }
        throw new SecondaryAccountSignedOutError(did, {cause: e})
      }
    } else {
      session = new PasswordSession(sessionData, hooks)
    }

    const bundle = buildBundle(session, account.pdsUrl)
    registerBundleKillSwitch(bundle, hooks.kill)
    if (isStale()) {
      /*
       * Evicted while resuming, e.g. because the account became current. The
       * live bundle now owns its tokens, so this session must not survive or
       * report anything.
       */
      disposeBundle(bundle)
      throw new Error('Secondary session was evicted while being created')
    }
    configureLabelersForAccount(bundle, did)

    const sessionRefreshJwt = refreshJwtOf(session.session)
    entry = {
      bundle,
      refreshJwts: new Set([refreshJwt, sessionRefreshJwt]),
      latestRefreshJwt: sessionRefreshJwt,
    }
    /*
     * Stored before the rotation below is reported, so the `sync` that report
     * triggers finds the session holding the token it just stored.
     */
    this.entries.set(did, entry)
    this.pending.delete(did)
    hooks.arm()

    // `resume` may have rotated the tokens while the hooks were disarmed.
    if (sessionRefreshJwt !== refreshJwt) {
      const resumedAccount = sessionDataToSessionAccount(
        session.session,
        session.session.service,
        account.pdsUrl,
      )
      if (resumedAccount) {
        this.onSessionChange(did, {
          type: 'updated',
          previousRefreshJwt: refreshJwt,
          account: resumedAccount,
        })
      }
    }
    return entry
  }

  private handleSessionChange(
    storedAccount: SessionAccount,
    bundle: SessionBundle,
    event: AtpSessionEvent,
    sessionData?: SessionData,
  ) {
    const did = storedAccount.did
    const entry = this.entries.get(did)
    if (!entry || entry.bundle !== bundle) {
      // A disposed session's late event must not touch the stored account.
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
        const nextRefreshJwt = refreshJwtOf(sessionData)
        entry.refreshJwts.add(nextRefreshJwt)
        entry.latestRefreshJwt = nextRefreshJwt
        const account = sessionDataToSessionAccount(
          sessionData,
          sessionData.service,
          storedAccount.pdsUrl,
        )
        if (account) {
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
        this.onSessionChange(did, {type: 'expired', refreshJwt})
        return
      }
      default:
        event satisfies never
    }
  }
}
