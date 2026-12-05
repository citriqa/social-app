import {useEffect, useMemo, useState} from 'react'
import type * as AgeRange from 'expo-age-range'
import {type Client} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'
import {computeAgeAssuranceRegionAccess} from '@bsky/sdk/utils'
import {queryOptions} from '@tanstack/react-query'

import {STALE} from '#/state/queries'
import {type GetAccountClients} from '#/state/queries/read-as-account'
import {createViewerQueryKey} from '#/state/queries/util'
import {useSession} from '#/state/session'
import {FALLBACK_REGION_CONFIG} from '#/ageAssurance/const'
import {
  fetchAgeAssuranceServerDataForAccount,
  getAgeAssuranceServerData,
  getConfigFromCache,
  getDeviceSignalsMapFromCache,
  getOtherRequiredDataFromCache,
  getServerStateFromCache,
  type OtherRequiredDataStatus,
  useAgeAssuranceServerDataContext,
} from '#/ageAssurance/data'
import {logger} from '#/ageAssurance/logger'
import {
  AgeAssuranceAccess,
  type AgeAssuranceFlags,
  type AgeAssuranceMetadata,
  type AgeAssuranceState,
  AgeAssuranceStatus,
  parseAccessFromString,
  parseStatusFromString,
} from '#/ageAssurance/types'
import {
  computeAgeAssuranceFlags,
  getAgeAssuranceDataFromDeviceSignals,
  getAgeAssuranceRegionConfigWithFallback,
} from '#/ageAssurance/util'
import {type Geolocation, useGeolocation} from '#/geolocation'
import {type app} from '#/lexicons'
import {device} from '#/storage'

/**
 * Get final evaluated age assurance state. Handles fallbacks and defers to
 * server state before computing access based on AA config from the server +
 * geolocation and other data.
 */
export function computeAgeAssuranceState({
  hasSession,
  geolocation,
  config,
  state,
  metadata,
  otherRequiredDataStatus,
  deviceSignals,
}: {
  hasSession: boolean
  geolocation: Geolocation
  config?: app.bsky.ageassurance.defs.Config
  state?: app.bsky.ageassurance.defs.State
  metadata?: AgeAssuranceMetadata
  otherRequiredDataStatus: OtherRequiredDataStatus
  deviceSignals?: AgeRange.AgeRangeResponse
}) {
  /**
   * This is where we control logged-out moderation prefs. It's all
   * downstream of AA now.
   */
  if (!hasSession)
    return {
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.Safe,
    }

  /**
   * This can happen if the prefetch fails (such as due to network issues).
   * The query handler will try it again, but if it continues to fail, of
   * course we won't have config.
   *
   * In this case, fail open to avoid blocking users.
   */
  if (!config) {
    logger.warn('useAgeAssuranceState: missing config')
    return {
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.Safe,
      error: 'config' as const,
    }
  }

  const region = getAgeAssuranceRegionConfigWithFallback(config, geolocation)
  const isAARequired = region.countryCode !== '*'
  const isTerminalState =
    state?.status === 'assured' || state?.status === 'blocked'

  /*
   * If we are in a terminal state and AA is required for this region,
   * we can trust the server state completely and avoid recomputing.
   */
  if (isTerminalState && isAARequired) {
    return {
      lastInitiatedAt: state.lastInitiatedAt,
      status: parseStatusFromString(state.status),
      access: parseAccessFromString(state.access),
    }
  }

  if (otherRequiredDataStatus === 'error') {
    return {
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.None,
      error: 'account-data' as const,
    }
  }

  /*
   * Otherwise, we need to compute the access based on the latest data. For
   * accounts with an accurate birthdate, our default fallback rules should
   * ensure correct access.
   *
   * In regions that permit on-device verification, the OS-provided age range
   * is treated as an assured age and fed into the rule engine, where it
   * matches `IfAssuredOverAge`/`IfAssuredUnderAge` rules.
   */
  const {assuredAge} = getAgeAssuranceDataFromDeviceSignals(
    region,
    deviceSignals,
  )
  const result = computeAgeAssuranceRegionAccess(region, {
    accountCreatedAt: metadata?.accountCreatedAt,
    declaredAge: metadata?.declaredAge,
    assuredAge,
  })
  const computed = {
    lastInitiatedAt: state?.lastInitiatedAt,
    // prefer server state
    status: state?.status
      ? parseStatusFromString(state?.status)
      : AgeAssuranceStatus.Unknown,
    // prefer server state
    access: result
      ? parseAccessFromString(result.access)
      : AgeAssuranceAccess.Full,
  }
  logger.debug('computeAgeAssuranceState', {
    region,
    state,
    metadata,
    computed,
  })
  return computed
}

/**
 * The age assurance of a signed-in account other than the current one, which
 * the app acts as without switching to it. Computed exactly as the current
 * account's is, from server data fetched for that account just now: data that
 * failed to load counts as it does for the current account, so an account the
 * app would keep out while current is kept out here too. It is not kept up to
 * date: call it again to see changes.
 */
export async function fetchAgeAssuranceForAccount({
  appviewClient,
  accountClient,
}: {
  appviewClient: Client
  accountClient: Client
}): Promise<{state: AgeAssuranceState; flags: AgeAssuranceFlags}> {
  const {
    geolocation,
    config,
    state: serverState,
    metadata,
    otherRequiredDataStatus,
    deviceSignals,
  } = await fetchAgeAssuranceServerDataForAccount({
    appviewClient,
    accountClient,
  })
  const state = computeAgeAssuranceState({
    hasSession: true,
    geolocation,
    config,
    state: serverState,
    metadata,
    otherRequiredDataStatus,
    deviceSignals,
  })
  return {
    state,
    flags: computeAgeAssuranceFlags({
      state,
      // As `useAgeAssuranceRegionConfigWithFallback` does.
      regionConfig: config
        ? getAgeAssuranceRegionConfigWithFallback(config, geolocation)
        : FALLBACK_REGION_CONFIG,
      metadata,
      deviceSignals,
    }),
  }
}

const ageAssuranceForAccountQueryKeyRoot = 'ageAssuranceForAccount'

/**
 * Query options for {@link fetchAgeAssuranceForAccount}, cached per account
 * for a minute. Everything that acts as a signed-in account other than the
 * current one reads that account's age assurance through these, so they all
 * judge it by the same state.
 */
export function ageAssuranceForAccountQueryOptions({
  did,
  getAccountClients,
}: {
  did: DidString
  getAccountClients: GetAccountClients
}) {
  return queryOptions({
    queryKey: createViewerQueryKey(ageAssuranceForAccountQueryKeyRoot, {
      viewer: did,
    }),
    staleTime: STALE.MINUTES.ONE,
    queryFn: async () => {
      const {appviewClient, pdsClient} = await getAccountClients(did)
      return fetchAgeAssuranceForAccount({
        appviewClient,
        accountClient: pdsClient,
      })
    },
  })
}

/**
 * This is a last-ditch helper for out-of-band reads of the AA state, such as
 * during account creation. Don't use it for anything else: it reads whatever is
 * cached, however old. For an account the app acts as without it being
 * current, use {@link fetchAgeAssuranceForAccount}, which fetches first.
 */
export function unsafeGetAndComputeAgeAssurance({did}: {did: string}) {
  const config = getConfigFromCache()
  const state = getServerStateFromCache({did})
  const requiredData = getOtherRequiredDataFromCache({did})
  const geolocation = device.get(['mergedGeolocation'])

  if (!geolocation || !config || !state || !requiredData) {
    return {
      state: {
        status: AgeAssuranceStatus.Unknown,
        access: AgeAssuranceAccess.Safe,
      },
    }
  }

  const {metadata, otherRequiredDataStatus, deviceSignals} =
    getAgeAssuranceServerData({
      config,
      geolocation,
      serverState: state,
      otherRequiredData: requiredData,
      otherRequiredDataFailed: false,
      deviceSignals: getDeviceSignalsMapFromCache({did}),
    })
  const computed = computeAgeAssuranceState({
    hasSession: true,
    config,
    geolocation,
    state: state.state,
    metadata,
    otherRequiredDataStatus,
    deviceSignals,
  })

  return {
    state: computed,
    flags: computeAgeAssuranceFlags({
      state: computed,
      regionConfig: getAgeAssuranceRegionConfigWithFallback(
        config,
        geolocation,
      ),
      metadata,
      deviceSignals,
    }),
  }
}

export function useAgeAssuranceState(): AgeAssuranceState {
  const {hasSession} = useSession()
  const geolocation = useGeolocation()
  const {config, state, metadata, otherRequiredDataStatus, deviceSignals} =
    useAgeAssuranceServerDataContext()

  return useMemo(
    () =>
      computeAgeAssuranceState({
        hasSession,
        config,
        geolocation,
        state,
        metadata,
        otherRequiredDataStatus,
        deviceSignals,
      }),
    [
      hasSession,
      geolocation,
      config,
      state,
      metadata,
      otherRequiredDataStatus,
      deviceSignals,
    ],
  )
}

export function useOnAgeAssuranceAccessUpdate(
  cb: (state: AgeAssuranceState) => void,
) {
  const state = useAgeAssuranceState()
  // start with null to ensure callback is called on first render
  const [prevAccess, setPrevAccess] = useState<AgeAssuranceAccess | null>(null)

  useEffect(() => {
    if (prevAccess !== state.access) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPrevAccess(state.access)
      cb(state)
      logger.debug(`useOnAgeAssuranceAccessUpdate`, {state})
    }
  }, [cb, state, prevAccess])
}
