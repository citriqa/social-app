import {type PropsWithChildren} from 'react'
import {renderHook} from '@testing-library/react-native'

import {type app} from '#/lexicons'
import {useLabelDefinitions} from '../label-defs'
import {
  type ModerationOptsLoadable,
  moderationOptsOverrideContext,
} from '../moderation-opts'

const BOB = 'did:plc:bob'
const LABELER = 'did:plc:labeler'

jest.mock('#/state/session', () => ({}))
jest.mock('#/state/preferences', () => ({}))
jest.mock('#/state/queries/preferences', () => ({}))
jest.mock('#/state/queries/labeler', () => ({}))
jest.mock('#/ageAssurance/state', () => ({}))
jest.mock('#/ageAssurance/util', () => ({}))

const labeler = {
  uri: `at://${LABELER}/app.bsky.labeler.service/self`,
  creator: {did: LABELER, handle: 'spiders.test', displayName: 'Spider Watch'},
} as unknown as app.bsky.labeler.defs.LabelerViewDetailed
const labelDefs = {[LABELER]: []}

function readLabelDefinitions(override: ModerationOptsLoadable | undefined) {
  const wrapper = ({children}: PropsWithChildren) => (
    <moderationOptsOverrideContext.Provider value={override}>
      {children}
    </moderationOptsOverrideContext.Provider>
  )
  return renderHook(() => useLabelDefinitions(), {wrapper}).result.current
}

describe('useLabelDefinitions', () => {
  it('gives the labelers of the account whose moderation overrides', () => {
    expect(
      readLabelDefinitions({
        status: 'ready',
        value: {userDid: BOB, prefs: {} as never, labelDefs},
        labelers: [labeler],
      }),
    ).toEqual({labelDefs, labelers: [labeler]})
  })

  it('gives the current account’s under an override without labelers', () => {
    expect(
      readLabelDefinitions({
        status: 'ready',
        value: {userDid: BOB, prefs: {} as never, labelDefs},
      }),
    ).toEqual({labelDefs: {}, labelers: []})
    expect(readLabelDefinitions(undefined)).toEqual({
      labelDefs: {},
      labelers: [],
    })
  })
})
