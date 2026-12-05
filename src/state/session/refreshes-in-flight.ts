import {type RefreshActivity, type Rotation} from './session-core'
import {sessionDataToSessionAccount} from './session-data'
import {type SessionAccount} from './types'

/**
 * Every session of each account that may still refresh its tokens: the live
 * bundle, a bundle being resumed for a switch or a cross-tab adoption, a live
 * bundle that was replaced while its refresh was in flight, and the secondary
 * sessions (see `SecondarySessionPool`).
 *
 * A token must not be revoked while a refresh is spending it: that refresh
 * would rotate it to a new token the server still accepts. So a sign-out waits
 * here for the account's refreshes in flight, and revokes the tokens they
 * rotated to as well (see {@link generations}).
 *
 * A new session of the account does not wait: a refresh that never answers
 * would hold up a switch to the account, and every read or action as it. It
 * starts from the newest tokens a refresh already rotated to (see
 * {@link rotations}). A refresh still in flight may then spend the same token
 * as the new session; the server accepts a just-replaced refresh token for a
 * grace period, the result of the late refresh is stored only while the
 * account still holds the token it consumed, and a session whose refresh is
 * rejected recovers from the newer stored tokens.
 *
 * A session stays tracked until it is finished (see
 * {@link RefreshActivity.isFinished}), so a session that was disposed while its
 * refresh was in flight is still waited for.
 */
export class RefreshesInFlight {
  private activities = new Map<string, Set<RefreshActivity>>()

  /**
   * Track a session of the account `did` until it is finished. Tracking the
   * same session again changes nothing.
   */
  track(did: string, activity: RefreshActivity) {
    this.prune(did)
    let activities = this.activities.get(did)
    if (!activities) {
      activities = new Set()
      this.activities.set(did, activities)
    }
    activities.add(activity)
  }

  /**
   * The rotations the account's sessions have made so far, without waiting for
   * a refresh still in flight.
   */
  rotations(did: string): Rotation[] {
    return rotationsOf(
      did,
      this.tracked(did).map(activity => activity.lastRotation()),
    )
  }

  /**
   * Resolves once none of the account's sessions tracked now has a refresh in
   * flight, with the rotations they made.
   */
  async settle(did: string): Promise<Rotation[]> {
    return rotationsOf(
      did,
      await Promise.all(this.tracked(did).map(activity => activity.settled())),
    )
  }

  /**
   * Every generation of `account`'s tokens once none of its sessions has a
   * refresh in flight, oldest first: its own, then each one a refresh rotated
   * the previous one to. The last is the newest.
   */
  async generations(account: SessionAccount): Promise<SessionAccount[]> {
    return rotationChain(account, await this.settle(account.did))
  }

  private tracked(did: string): RefreshActivity[] {
    this.prune(did)
    return [...(this.activities.get(did) ?? [])]
  }

  private prune(did: string) {
    const activities = this.activities.get(did)
    if (!activities) {
      return
    }
    for (const activity of activities) {
      if (activity.isFinished()) {
        activities.delete(activity)
      }
    }
    if (!activities.size) {
      this.activities.delete(did)
    }
  }
}

function rotationsOf(
  did: string,
  rotations: (Rotation | undefined)[],
): Rotation[] {
  return rotations.filter(
    (rotation): rotation is Rotation =>
      !!rotation && rotation.sessionData.did === did,
  )
}

/**
 * Follow `account`'s refresh token through `rotations`: each rotation that
 * consumed the token reached so far moves on to the tokens it rotated to.
 * Returns every generation reached, starting with `account`.
 */
function rotationChain(
  account: SessionAccount,
  rotations: readonly Rotation[],
): SessionAccount[] {
  const chain = [account]
  for (let i = 0; i < rotations.length; i++) {
    const latest = chain[chain.length - 1]
    const next = rotations.find(r => r.consumedRefreshJwt === latest.refreshJwt)
    const rotated =
      next &&
      sessionDataToSessionAccount(
        next.sessionData,
        next.sessionData.service,
        account.pdsUrl,
      )
    if (!rotated) {
      break
    }
    chain.push(rotated)
  }
  return chain
}

/** The newest tokens of `account` that `rotations` lead to, see {@link rotationChain}. */
export function applyRotations(
  account: SessionAccount,
  rotations: readonly Rotation[],
): SessionAccount {
  const chain = rotationChain(account, rotations)
  return chain[chain.length - 1]
}
