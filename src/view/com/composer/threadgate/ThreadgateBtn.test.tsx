import {type DidString} from '@atproto/syntax'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {act, render} from '@testing-library/react-native'

import {type Loadable} from '#/lib/loadable'
import {type ThreadgateAllowUISetting} from '#/state/queries/threadgate'
import {type app} from '#/lexicons'
import {ThreadgateBtn} from './ThreadgateBtn'

let mockDefaults: Loadable<app.bsky.actor.defs.PostInteractionSettingsPref>
const mockDialog = jest.fn((_props: Record<string, unknown>) => null)
const mockPersist = jest.fn()
const mockToast = jest.fn()
let mockOtherAccountDid: DidString | undefined

// Only the pure helpers, without the queries and the app they reach.
jest.mock('#/state/queries/threadgate', () =>
  jest.requireActual('#/state/queries/threadgate/util'),
)
jest.mock('#/state/queries/post-interaction-settings', () => ({
  usePostInteractionSettingsQuery: () => mockDefaults,
  usePostInteractionSettingsMutation: () => ({
    mutate: mockPersist,
    isPending: false,
  }),
}))
jest.mock('#/state/session/useOtherAccountDid', () => ({
  useOtherAccountDid: () => mockOtherAccountDid,
}))
jest.mock('#/components/dialogs/PostInteractionSettingsDialog', () => ({
  PostInteractionSettingsControlledDialog: (props: Record<string, unknown>) =>
    mockDialog(props),
}))
jest.mock('#/components/Dialog', () => ({
  useDialogControl: () => ({open: jest.fn(), close: jest.fn()}),
}))
jest.mock('#/components/Tooltip', () => ({
  Outer: ({children}: {children: React.ReactNode}) => children,
  Target: () => null,
  BubbleText: () => null,
}))
jest.mock('#/components/Button', () => ({}))
jest.mock('#/components/icons/Chevron', () => ({}))
jest.mock('#/components/icons/Globe', () => ({}))
jest.mock('#/components/icons/Group', () => ({}))
jest.mock('#/components/Toast', () => ({
  show: (...args: unknown[]) => mockToast(...args),
}))
jest.mock('#/analytics', () => ({useAnalytics: () => ({metric: jest.fn()})}))
jest.mock('#/storage/hooks/threadgate-nudged', () => ({
  useThreadgateNudged: () => [true, jest.fn()],
}))

const BOB = 'did:plc:bob' as DidString
const CAROL_LIST = 'at://did:plc:carol/app.bsky.graph.list/abc'
const everybody: ThreadgateAllowUISetting[] = [{type: 'everybody'}]
const postgate = {
  $type: 'app.bsky.feed.postgate',
  post: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  embeddingRules: [],
} as unknown as app.bsky.feed.postgate.Main

function dialogProps(
  threadgateAllowUISettings: ThreadgateAllowUISetting[] = everybody,
) {
  i18n.loadAndActivate({locale: 'en', messages: {}})
  render(
    <I18nProvider i18n={i18n}>
      <ThreadgateBtn
        accountDid={BOB}
        accountHandle="bob.test"
        postgate={postgate}
        onChangePostgate={jest.fn()}
        threadgateAllowUISettings={threadgateAllowUISettings}
        onChangeThreadgateAllowUISettings={jest.fn()}
        onSave={jest.fn()}
      />
    </I18nProvider>,
  )
  return mockDialog.mock.lastCall![0]
}

describe('ThreadgateBtn', () => {
  it('offers saving as the defaults once they load, if the settings differ', () => {
    mockDefaults = {status: 'ready', value: {threadgateAllowRules: undefined}}
    expect(dialogProps()).toMatchObject({
      isDirty: false,
      persist: false,
      isPersistUnavailable: false,
    })
    expect(dialogProps([{type: 'nobody'}])).toMatchObject({
      isDirty: true,
      persist: false,
    })
  })

  it('offers nothing while the defaults load', () => {
    mockDefaults = {status: 'loading'}
    expect(dialogProps()).toMatchObject({
      isDirty: false,
      persist: undefined,
      isPersistUnavailable: false,
    })
  })

  it('says why saving as the defaults is not offered when they fail to load', () => {
    mockDefaults = {status: 'error', error: new Error('offline')}
    expect(dialogProps()).toMatchObject({
      persist: undefined,
      isPersistUnavailable: true,
    })
  })

  describe('saving a list it does not own as the defaults', () => {
    beforeEach(() => {
      mockDefaults = {status: 'ready', value: {threadgateAllowRules: undefined}}
      mockPersist.mockClear()
      mockToast.mockClear()
    })

    function saveAsDefaults() {
      const settings: ThreadgateAllowUISetting[] = [
        {type: 'list', list: CAROL_LIST},
      ]
      const {onChangePersist} = dialogProps(settings)
      act(() => {
        ;(onChangePersist as (v: boolean) => void)(true)
      })
      act(() => {
        ;(mockDialog.mock.lastCall![0].onSave as () => void)()
      })
    }

    it('is allowed for the current account', () => {
      mockOtherAccountDid = undefined
      saveAsDefaults()
      expect(mockPersist).toHaveBeenCalled()
      expect(mockToast).not.toHaveBeenCalled()
    })

    it('is refused for another account', () => {
      mockOtherAccountDid = BOB
      saveAsDefaults()
      expect(mockPersist).not.toHaveBeenCalled()
      expect(mockToast).toHaveBeenCalled()
    })
  })
})
