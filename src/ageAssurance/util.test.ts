import {type ModerationPrefs} from '@bsky/sdk/moderation'

import {DEFAULT_LOGGED_OUT_LABEL_PREFERENCES} from '#/state/queries/preferences/const'
import {AgeAssuranceAccess} from '#/ageAssurance/types'
import {
  applyAgeAssuranceToModerationPrefs,
  getAgeAssuranceRegionConfigForGeolocation,
} from '#/ageAssurance/util'
import {type app} from '#/lexicons'

jest.mock('#/ageAssurance/data')

/*
 * Platform scoping is applied locally in `util.ts` (the SDK region matcher
 * takes no platform filter). The jest preset is `jest-expo/ios`, so
 * `AGE_ASSURANCE_PLATFORM` resolves to `ios` in these tests.
 */
describe('getAgeAssuranceRegionConfigForGeolocation', () => {
  const region = (
    countryCode: string,
    regionCode?: string,
    platforms?: app.bsky.ageassurance.defs.ConfigRegion['platforms'],
  ): app.bsky.ageassurance.defs.ConfigRegion => ({
    countryCode,
    regionCode,
    platforms,
    minAccessAge: 13,
    rules: [],
  })

  it('skips regions for other platforms and continues matching', () => {
    const web = region('US', undefined, ['web'])
    const ios = region('US', undefined, ['ios'])

    expect(
      getAgeAssuranceRegionConfigForGeolocation(
        {regions: [web, ios]},
        {countryCode: 'US', regionCode: undefined},
      ),
    ).toBe(ios)
  })

  it('matches a region-specific config before a later country config', () => {
    const texas = region('US', 'TX')
    const us = region('US')

    expect(
      getAgeAssuranceRegionConfigForGeolocation(
        {regions: [texas, us]},
        {countryCode: 'US', regionCode: 'TX'},
      ),
    ).toBe(texas)
  })
})

describe('applyAgeAssuranceToModerationPrefs', () => {
  const prefs = {
    adultContentEnabled: true,
    labels: {porn: 'show'},
    labelers: [],
    mutedWords: [],
    hiddenPosts: [],
  } as unknown as ModerationPrefs

  it('leaves the prefs of an account with full access as they are', () => {
    expect(
      applyAgeAssuranceToModerationPrefs(prefs, {
        state: {access: AgeAssuranceAccess.Full},
        flags: {adultContentDisabled: false},
      }),
    ).toBe(prefs)
  })

  it.each([
    [
      'without full access',
      {
        state: {access: AgeAssuranceAccess.Safe},
        flags: {adultContentDisabled: false},
      },
    ],
    [
      'with adult content disabled',
      {
        state: {access: AgeAssuranceAccess.Full},
        flags: {adultContentDisabled: true},
      },
    ],
    [
      'whose flags are unknown and access is not full',
      {state: {access: AgeAssuranceAccess.Safe}},
    ],
  ])('restricts the prefs of an account %s', (_, ageAssurance) => {
    expect(applyAgeAssuranceToModerationPrefs(prefs, ageAssurance)).toEqual({
      ...prefs,
      adultContentEnabled: false,
      labels: DEFAULT_LOGGED_OUT_LABEL_PREFERENCES,
    })
  })
})
