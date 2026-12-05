import {type Client} from '@atproto/lex'

import {getAge} from '#/lib/strings/time'
import {fetchAgeAssuranceServerDataForAccount} from '#/ageAssurance/data'
import {
  computeAgeAssuranceState,
  fetchAgeAssuranceForAccount,
} from '#/ageAssurance/state'
import {
  AgeAssuranceAccess,
  AgeAssuranceStatus,
  getAgeAssuranceBlock,
} from '#/ageAssurance/types'

jest.mock('#/ageAssurance/data', () => ({
  fetchAgeAssuranceServerDataForAccount: jest.fn(),
}))
jest.mock('#/ageAssurance/logger', () => ({
  logger: {
    debug: jest.fn(),
    warn: jest.fn(),
  },
}))
jest.mock('#/state/session', () => ({}))

const geolocation = {
  countryCode: undefined,
  regionCode: undefined,
}

describe('computeAgeAssuranceState', () => {
  it('computes access while required account data is pending', () => {
    expect(
      computeAgeAssuranceState({
        hasSession: true,
        geolocation,
        config: {regions: []},
        otherRequiredDataStatus: 'pending',
      }),
    ).toMatchObject({
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.None,
    })
  })

  it('denies access when required account data fails', () => {
    expect(
      computeAgeAssuranceState({
        hasSession: true,
        geolocation,
        config: {regions: []},
        otherRequiredDataStatus: 'error',
      }),
    ).toEqual({
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.None,
      error: 'account-data',
    })
  })

  it('computes access after a successful response without a birthdate', () => {
    expect(
      computeAgeAssuranceState({
        hasSession: true,
        geolocation,
        config: {regions: []},
        metadata: {birthdate: undefined},
        otherRequiredDataStatus: 'success',
      }),
    ).toMatchObject({
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.None,
    })
  })

  it('preserves authoritative terminal server state without account data', () => {
    expect(
      computeAgeAssuranceState({
        hasSession: true,
        geolocation: {countryCode: 'AA', regionCode: undefined},
        config: {
          regions: [
            {
              countryCode: 'AA',
              minAccessAge: 13,
              rules: [],
            },
          ],
        },
        state: {status: 'blocked', access: 'none'},
        otherRequiredDataStatus: 'error',
      }),
    ).toMatchObject({
      status: AgeAssuranceStatus.Blocked,
      access: AgeAssuranceAccess.None,
    })
  })
})

describe('fetchAgeAssuranceForAccount', () => {
  const clients = {
    appviewClient: {did: 'did:plc:bob'} as unknown as Client,
    accountClient: {
      did: 'did:plc:bob',
      assertDid: 'did:plc:bob',
    } as unknown as Client,
  }
  const config = {regions: []}
  const adult = {birthdate: new Date('1990-01-01').toISOString()}
  const child = {birthdate: new Date('2020-01-01').toISOString()}

  function serverData(data: {
    config?: typeof config
    otherRequiredData?: {birthdate: string}
    otherRequiredDataStatus?: 'success' | 'error'
  }) {
    const {otherRequiredData = adult, otherRequiredDataStatus = 'success'} =
      data
    jest.mocked(fetchAgeAssuranceServerDataForAccount).mockResolvedValue({
      geolocation,
      config: 'config' in data ? data.config : config,
      state: undefined,
      metadata: {
        accountCreatedAt: undefined,
        declaredAge:
          otherRequiredDataStatus === 'success'
            ? getAge(new Date(otherRequiredData.birthdate))
            : undefined,
        birthdate:
          otherRequiredDataStatus === 'success'
            ? otherRequiredData.birthdate
            : undefined,
      },
      otherRequiredDataStatus,
      deviceSignals: undefined,
    })
  }

  it('keeps out an account whose required data failed to load', async () => {
    serverData({otherRequiredDataStatus: 'error'})
    const {state} = await fetchAgeAssuranceForAccount(clients)
    expect(state).toEqual({
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.None,
      error: 'account-data',
    })
    expect(getAgeAssuranceBlock(state)).toBe('account-data')
  })

  it('computes access from the birthdate without server state', async () => {
    serverData({otherRequiredData: child})
    const {state} = await fetchAgeAssuranceForAccount(clients)
    expect(state.access).toBe(AgeAssuranceAccess.None)
    expect(getAgeAssuranceBlock(state)).toBe('no-access')

    serverData({otherRequiredData: adult})
    const {state: adultState} = await fetchAgeAssuranceForAccount(clients)
    expect(adultState.access).toBe(AgeAssuranceAccess.Full)
    expect(getAgeAssuranceBlock(adultState)).toBeUndefined()
  })

  it('fails open only when the config is missing', async () => {
    serverData({config: undefined, otherRequiredData: child})
    const {state} = await fetchAgeAssuranceForAccount(clients)
    expect(state).toEqual({
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.Safe,
      error: 'config',
    })
  })
})
