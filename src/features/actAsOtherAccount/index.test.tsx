import {isValidElement} from 'react'
import {AccessibilityInfo} from 'react-native'
import {type ModerationOpts} from '@bsky/sdk/moderation'
import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {
  QueryClient,
  QueryClientProvider,
  type useMutation,
} from '@tanstack/react-query'
import {act, render as rtlRender, waitFor} from '@testing-library/react-native'

import {sanitizeHandle} from '#/lib/strings/handles'
import {type PostInteractionAsAccountKind} from '#/state/queries/post'
import {type SessionAccount} from '#/state/session'
import {AgeAssuranceAccess, AgeAssuranceStatus} from '#/ageAssurance/types'
import {useActAsOtherAccount} from '#/features/actAsOtherAccount'
import {type PostForAccount} from '#/features/actAsOtherAccount/eligibility'
import {type app} from '#/lexicons'

type Variables = {
  account: SessionAccount
  kind: PostInteractionAsAccountKind
  accountPost: app.bsky.feed.defs.PostView
  addBlock?: string
  only?: 'add' | 'remove'
}
type Pending = {
  variables: Variables
  resolve: (value: {active: boolean; changed: boolean}) => void
  reject: (error: unknown) => void
}

const mockPending: Pending[] = []
const mockMetric = jest.fn()
const mockToast = jest.fn()
const mockLoggerError = jest.fn()
const mockFetchAgeAssurance = jest.fn()
const mockFetchAccountPost = jest.fn()
const mockFetchModerationOpts = jest.fn()
const mockConfirm = jest.fn()
const mockUseDialogControl = jest.fn(() => ({open: () => {}, close: () => {}}))
let mockEnabled = true
let mockCurrentDid: string | undefined
const mockIsAccountSignedIn = jest.fn((_account: unknown) => true)
let mockOnSelectAccount: ((account: SessionAccount) => void) | undefined
let mockActionsDialog:
  | {
      account: SessionAccount | undefined
      onAction: (
        account: SessionAccount,
        kind: PostInteractionAsAccountKind,
        options: {read: PostForAccount; only: 'add' | 'remove'},
      ) => void
    }
  | undefined

jest.mock('#/state/queries/post', () => {
  const {useMutation: useMockMutation} = jest.requireActual<{
    useMutation: typeof useMutation
  }>('@tanstack/react-query')
  return {
    PostInteractionAsAccountBlockedError: class extends Error {
      mockBlock: string
      constructor(mockBlock: string) {
        super(mockBlock)
        this.mockBlock = mockBlock
      }
      get block() {
        return this.mockBlock
      }
    },
    PostNotFoundError: class extends Error {},
    fetchAccountPost: ({accountDid}: {accountDid: string}) =>
      mockFetchAccountPost(accountDid),
    usePostInteractionAsAccountMutation: () => {
      return useMockMutation({
        mutationFn: (variables: Variables) =>
          new Promise<{active: boolean; changed: boolean}>(
            (resolve, reject) => {
              mockPending.push({variables, resolve, reject})
            },
          ),
      })
    },
  }
})
jest.mock('#/state/session', () => ({
  SecondaryAccountSignedOutError: class extends Error {},
  getOtherSignedInAccounts: (
    accounts: {did: string}[],
    currentDid: string | undefined,
  ) => accounts.filter(a => a.did !== currentDid && mockIsAccountSignedIn(a)),
  useGetAccountClients: () => () => Promise.resolve({}),
  useGetCurrentAccountDid: () => () => mockCurrentDid,
  useSession: () => ({
    accounts: [mockCurrent, mockAlice, mockBob],
    currentAccount: mockCurrent,
  }),
}))
jest.mock('#/state/preferences/moderation-opts', () => ({
  fetchModerationOptsForAccount: (args: {did: string}) =>
    mockFetchModerationOpts(args),
}))
jest.mock('#/ageAssurance/state', () => ({
  ageAssuranceForAccountQueryOptions: ({did}: {did: string}) => ({
    queryKey: ['ageAssuranceForAccount', did],
    queryFn: () => mockFetchAgeAssurance(did),
  }),
}))
jest.mock('#/analytics', () => ({
  useAnalytics: () => ({
    metric: mockMetric,
    features: {enabled: () => mockEnabled, ActAsOtherAccountEnable: 'enabled'},
  }),
}))
jest.mock('#/env', () => ({
  ...jest.requireActual<typeof import('#/env')>('#/env'),
  IS_IOS: true,
}))
jest.mock('#/lib/haptics', () => ({
  useHaptics: () => ({confirm: mockConfirm}),
}))
jest.mock('#/components/Dialog', () => ({
  useDialogControl: () => mockUseDialogControl(),
}))
jest.mock('#/components/dialogs/SwitchAccount', () => ({
  AccountPickerDialog: (props: {
    onSelectAccount: (account: SessionAccount) => void
  }) => {
    mockOnSelectAccount = props.onSelectAccount
    return null
  },
}))
jest.mock('#/features/actAsOtherAccount/ActionsDialog', () => ({
  ActionsDialog: (props: NonNullable<typeof mockActionsDialog>) => {
    mockActionsDialog = props
    return null
  },
}))
jest.mock('#/components/Toast', () => ({
  show: (...args: unknown[]) => mockToast(...args),
  Outer: () => null,
  Icon: () => null,
  Text: () => null,
  Action: () => null,
}))
jest.mock('#/logger', () => ({
  ...jest.requireActual<typeof import('#/logger')>('#/logger'),
  logger: {error: (...args: unknown[]) => mockLoggerError(...args)},
}))

const mockCurrent = {
  service: 'https://pds.test',
  did: 'did:plc:current',
  handle: 'current.test',
} satisfies SessionAccount
const mockAlice = {
  service: 'https://pds.test',
  did: 'did:plc:alice',
  handle: 'alice.test',
} satisfies SessionAccount
const mockBob = {
  service: 'https://pds.test',
  did: 'did:plc:bob',
  handle: 'bob.test',
} satisfies SessionAccount
const aliceHandle = sanitizeHandle(mockAlice.handle, '@')
const bobHandle = sanitizeHandle(mockBob.handle, '@')
const post = {
  $type: 'app.bsky.feed.defs#postView',
  uri: 'at://did:plc:author/app.bsky.feed.post/1',
  cid: 'cid',
  author: {did: 'did:plc:author', handle: 'author.test'},
  record: {
    $type: 'app.bsky.feed.post',
    text: 'by the author',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  indexedAt: '2026-01-01T00:00:00.000Z',
} as app.bsky.feed.defs.PostView

i18n.loadAndActivate({locale: 'en', messages: {}})

const moderationOpts: ModerationOpts = {
  userDid: mockAlice.did,
  prefs: {
    adultContentEnabled: true,
    labels: {},
    labelers: [],
    mutedWords: [],
    hiddenPosts: [],
  },
}

beforeEach(() => {
  mockPending.length = 0
  mockEnabled = true
  mockCurrentDid = mockCurrent.did
  mockOnSelectAccount = undefined
  mockActionsDialog = undefined
  jest.clearAllMocks()
  mockIsAccountSignedIn.mockImplementation(() => true)
  mockFetchAccountPost.mockResolvedValue(post)
  mockFetchModerationOpts.mockResolvedValue(moderationOpts)
  mockFetchAgeAssurance.mockResolvedValue({
    state: {
      status: AgeAssuranceStatus.Unknown,
      access: AgeAssuranceAccess.Full,
    },
  })
})

function render() {
  const queryClient = new QueryClient({
    defaultOptions: {mutations: {retry: false}},
  })
  const result: {current?: ReturnType<typeof useActAsOtherAccount>} = {}
  function Harness() {
    result.current = useActAsOtherAccount({post, logContext: 'FeedItem'})
    return result.current.dialog
  }
  rtlRender(
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        <Harness />
      </I18nProvider>
    </QueryClientProvider>,
  )
  return result as {current: ReturnType<typeof useActAsOtherAccount>}
}

/** Long-presses the control for `kind`, then picks `account`. */
function actAs(
  result: ReturnType<typeof render>,
  kind: PostInteractionAsAccountKind,
  account: SessionAccount,
) {
  act(() => {
    result.current.start?.(kind)
  })
  act(() => {
    mockOnSelectAccount?.(account)
  })
}

/** What a toast says, its options, and its button, if it has one. */
function toastAt(index: number) {
  const [content, options] = mockToast.mock.calls[index] as [
    unknown,
    {type?: string} | undefined,
  ]
  if (typeof content === 'string') {
    return {text: content, type: options?.type, action: undefined}
  }
  if (!isValidElement<{children: React.ReactElement[]}>(content)) {
    throw new Error('Unexpected toast content')
  }
  const children = content.props.children
  const prop = <T,>(i: number) => (children[i].props as {children: T}).children
  const action = children[2].props as {label: string; onPress: () => void}
  return {text: prop<string>(1), type: options?.type, action}
}

function toasts() {
  return mockToast.mock.calls.map((_, i) => {
    const {text, type, action} = toastAt(i)
    return {text, type, action: action?.label}
  })
}

describe('useActAsOtherAccount', () => {
  it('handles the success of every overlapping action', async () => {
    const result = render()

    actAs(result, 'like', mockAlice)
    actAs(result, 'repost', mockBob)
    await waitFor(() => expect(mockPending).toHaveLength(2))

    await act(() => {
      mockPending[1].resolve({active: true, changed: true})
      mockPending[0].resolve({active: true, changed: true})
      return Promise.resolve()
    })

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2))
    expect(toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringContaining(bobHandle),
          type: 'success',
        }),
        expect.objectContaining({
          text: expect.stringContaining(aliceHandle),
          type: 'success',
        }),
      ]),
    )
    // Picking each account commits its action.
    expect(mockConfirm).toHaveBeenCalledTimes(2)
    expect(mockMetric).toHaveBeenCalledWith('post:actAsAccount:toggle', {
      kind: 'like',
      active: true,
      logContext: 'FeedItem',
    })
    expect(mockMetric).toHaveBeenCalledWith('post:actAsAccount:toggle', {
      kind: 'repost',
      active: true,
      logContext: 'FeedItem',
    })
    // Nothing identifying the post, its author or the feed.
    expect(mockMetric).toHaveBeenCalledWith('post:actAsAccount:open', {
      kind: 'like',
      logContext: 'FeedItem',
    })
  })

  it('never removes from a long press', async () => {
    const result = render()

    actAs(result, 'like', mockAlice)
    await waitFor(() => expect(mockPending).toHaveLength(1))

    expect(mockPending[0].variables.only).toBe('add')
  })

  it('acts at once as the only other account, adding only', async () => {
    mockIsAccountSignedIn.mockImplementation(a => a === mockAlice)
    const result = render()

    act(() => {
      result.current.start?.('bookmark')
    })

    await waitFor(() => expect(mockPending).toHaveLength(1))
    expect(mockPending[0].variables).toMatchObject({
      account: mockAlice,
      kind: 'bookmark',
      only: 'add',
    })
    // The long press's own haptic stands for it.
    expect(mockConfirm).not.toHaveBeenCalled()
  })

  it('offers to remove what the account already has, as that account', async () => {
    const result = render()

    actAs(result, 'like', mockAlice)
    await waitFor(() => expect(mockPending).toHaveLength(1))
    await act(() => {
      mockPending[0].resolve({active: true, changed: false})
      return Promise.resolve()
    })

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1))
    const toast = toastAt(0)
    expect(toast.type).toBe('warning')

    act(() => toast.action?.onPress())

    await waitFor(() => expect(mockPending).toHaveLength(2))
    expect(mockPending[1].variables).toMatchObject({
      account: mockAlice,
      kind: 'like',
      only: 'remove',
    })
  })

  it('undoes an interaction it added, as the same account', async () => {
    const result = render()

    actAs(result, 'repost', mockBob)
    await waitFor(() => expect(mockPending).toHaveLength(1))
    await act(() => {
      mockPending[0].resolve({active: true, changed: true})
      return Promise.resolve()
    })
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1))

    act(() => toastAt(0).action?.onPress())

    await waitFor(() => expect(mockPending).toHaveLength(2))
    expect(mockPending[1].variables).toMatchObject({
      account: mockBob,
      kind: 'repost',
      only: 'remove',
    })
  })

  it('refuses an account whose age assurance keeps it out of the app', async () => {
    mockFetchAgeAssurance.mockImplementation((did: string) =>
      Promise.resolve({
        state:
          did === mockAlice.did
            ? {
                status: AgeAssuranceStatus.Blocked,
                access: AgeAssuranceAccess.None,
              }
            : {
                status: AgeAssuranceStatus.Unknown,
                access: AgeAssuranceAccess.Unknown,
                error: 'account-data',
              },
      }),
    )
    const result = render()

    actAs(result, 'like', mockAlice)
    actAs(result, 'repost', mockBob)

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2))
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(aliceHandle),
      {type: 'warning'},
    )
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining(bobHandle), {
      type: 'error',
    })
    expect(mockPending).toHaveLength(0)
    expect(mockMetric).not.toHaveBeenCalledWith(
      'post:actAsAccount:toggle',
      expect.anything(),
    )
  })

  it('refuses a taken-down or deactivated account without acting', async () => {
    const result = render()

    actAs(result, 'like', {...mockAlice, status: 'takendown'})
    actAs(result, 'repost', {...mockBob, status: 'deactivated'})

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2))
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(aliceHandle),
      {type: 'warning'},
    )
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining(bobHandle), {
      type: 'warning',
    })
    expect(mockFetchAgeAssurance).not.toHaveBeenCalled()
    expect(mockPending).toHaveLength(0)
  })

  it('refuses an account whose age assurance cannot be read', async () => {
    mockFetchAgeAssurance.mockRejectedValue(new Error('unexpected'))
    const result = render()

    actAs(result, 'bookmark', mockAlice)

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1))
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(aliceHandle),
      {type: 'error'},
    )
    expect(mockPending).toHaveLength(0)
  })

  it('handles the failure of an earlier overlapping action', async () => {
    const {SecondaryAccountSignedOutError} = jest.requireMock<{
      SecondaryAccountSignedOutError: new () => Error
    }>('#/state/session')
    const result = render()

    actAs(result, 'like', mockAlice)
    actAs(result, 'bookmark', mockBob)
    await waitFor(() => expect(mockPending).toHaveLength(2))

    await act(() => {
      mockPending[1].reject(new Error('unexpected'))
      mockPending[0].reject(new SecondaryAccountSignedOutError())
      return Promise.resolve()
    })

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2))
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining(bobHandle), {
      type: 'error',
    })
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(aliceHandle),
      {type: 'error'},
    )
    expect(mockLoggerError).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).toHaveBeenCalledWith(
      'actAsOtherAccount: interaction failed',
      expect.objectContaining({kind: 'bookmark'}),
    )
  })

  it('hands the account’s view of the post and why it may not add to the interaction', async () => {
    const blocked = {
      ...post,
      author: {...post.author, viewer: {blockedBy: true}},
    }
    mockFetchAccountPost.mockResolvedValue(blocked)
    const result = render()

    actAs(result, 'like', mockAlice)
    actAs(result, 'bookmark', mockBob)
    await waitFor(() => expect(mockPending).toHaveLength(2))

    expect(mockPending[0].variables).toMatchObject({
      accountPost: blocked,
      addBlock: 'blocked',
    })
    // A block doesn't stop saving a post.
    expect(mockPending[1].variables.addBlock).toBeUndefined()
    // Posts hidden on this device don't stop it either.
    expect(mockFetchModerationOpts).toHaveBeenCalledWith(
      expect.objectContaining({hiddenPosts: undefined}),
    )
  })

  it('refuses a post the account can’t see without writing anything', async () => {
    const {PostNotFoundError} = jest.requireMock<{
      PostNotFoundError: new () => Error
    }>('#/state/queries/post')
    mockFetchAccountPost.mockRejectedValue(new PostNotFoundError())
    const result = render()

    actAs(result, 'like', mockAlice)

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1))
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(aliceHandle),
      {type: 'warning'},
    )
    expect(mockPending).toHaveLength(0)
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  describe('from the post menu', () => {
    it('lists the actions for the only other account, acting on its read', async () => {
      mockIsAccountSignedIn.mockImplementation(a => a === mockAlice)
      const result = render()

      act(() => {
        result.current.openActions?.()
      })
      expect(mockActionsDialog?.account).toBe(mockAlice)

      const read = {post, moderationOpts}
      act(() => {
        mockActionsDialog?.onAction(mockAlice, 'like', {read, only: 'add'})
      })

      await waitFor(() => expect(mockPending).toHaveLength(1))
      expect(mockPending[0].variables).toMatchObject({
        account: mockAlice,
        kind: 'like',
        accountPost: post,
        only: 'add',
      })
      // Read once, by the dialog.
      expect(mockFetchAccountPost).not.toHaveBeenCalled()
    })

    it('picks the account first when there are several', () => {
      const result = render()

      act(() => {
        result.current.openActions?.()
      })
      expect(mockActionsDialog?.account).toBeUndefined()
      act(() => {
        mockOnSelectAccount?.(mockBob)
      })

      expect(mockActionsDialog?.account).toBe(mockBob)
    })
  })

  it('does nothing and offers nothing while the feature is off', () => {
    mockEnabled = false
    const result = render()

    expect(result.current.start).toBeUndefined()
    expect(result.current.openActions).toBeUndefined()
    expect(result.current.dialog).toBeNull()
    expect(result.current.pickLabel).toBeUndefined()
    // Every post's controls call it, so it sets up nothing per post.
    expect(mockUseDialogControl).not.toHaveBeenCalled()
  })
})

describe('useActAsOtherAccount undo', () => {
  const likedRead = {
    post: {...post, viewer: {like: 'at://did:plc:alice/app.bsky.feed.like/1'}},
    moderationOpts,
  } as unknown as PostForAccount

  /** Opens the post menu's actions for Alice and picks “Remove like”. */
  function removeLikeFromMenu(account: SessionAccount) {
    mockIsAccountSignedIn.mockImplementation(a => a === mockAlice)
    const result = render()
    act(() => {
      result.current.openActions?.()
    })
    act(() => {
      mockActionsDialog?.onAction(account, 'like', {
        read: likedRead,
        only: 'remove',
      })
    })
  }

  /** Likes as Alice by long press and returns the toast's Undo. */
  async function likeAndGetUndo() {
    mockIsAccountSignedIn.mockImplementation(a => a === mockAlice)
    const result = render()
    act(() => {
      result.current.start?.('like')
    })
    await waitFor(() => expect(mockPending).toHaveLength(1))
    await act(() => {
      mockPending[0].resolve({active: true, changed: true})
      return Promise.resolve()
    })
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1))
    return toastAt(0).action!
  }

  it('removes as an account that may no longer act', async () => {
    removeLikeFromMenu({...mockAlice, status: 'takendown'})
    await waitFor(() => expect(mockPending).toHaveLength(1))
    expect(mockPending[0].variables.only).toBe('remove')
    expect(mockToast).not.toHaveBeenCalled()
  })

  it('removes as an account age assurance keeps out', async () => {
    mockFetchAgeAssurance.mockResolvedValue({
      state: {
        status: AgeAssuranceStatus.Blocked,
        access: AgeAssuranceAccess.None,
      },
    })
    removeLikeFromMenu(mockAlice)
    await waitFor(() => expect(mockPending).toHaveLength(1))
    expect(mockFetchAgeAssurance).not.toHaveBeenCalled()
  })

  it('says nothing changed when there was nothing to remove', async () => {
    const undo = await likeAndGetUndo()
    act(() => {
      undo.onPress()
    })
    await waitFor(() => expect(mockPending).toHaveLength(2))
    await act(() => {
      mockPending[1].resolve({active: false, changed: false})
      return Promise.resolve()
    })
    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(2))
    expect(toastAt(1).text).toBe(`${aliceHandle} hasn’t liked this`)
    expect(mockMetric).not.toHaveBeenCalledWith(
      'post:actAsAccount:toggle',
      expect.objectContaining({active: false}),
    )
  })

  it.each([
    ['signs out', undefined],
    ['is switched away from', mockBob.did],
  ])('does nothing once the current account %s', async (_, nextCurrentDid) => {
    const undo = await likeAndGetUndo()
    mockCurrentDid = nextCurrentDid
    act(() => {
      undo.onPress()
    })
    await act(() => new Promise(resolve => setTimeout(resolve, 0)))
    expect(mockPending).toHaveLength(1)
  })

  it('announces the result to VoiceOver', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockImplementation(() => {})
    await likeAndGetUndo()
    expect(announce).toHaveBeenCalledWith(toastAt(0).text, {queue: true})
    announce.mockRestore()
  })
})

it('refuses an account still in the signup queue', async () => {
  mockIsAccountSignedIn.mockImplementation(a => a === mockAlice)
  const result = render()
  act(() => {
    result.current.openActions?.()
  })
  act(() => {
    mockActionsDialog?.onAction({...mockAlice, signupQueued: true}, 'like', {
      read: {post, moderationOpts},
      only: 'add',
    })
  })
  await waitFor(() => expect(mockToast).toHaveBeenCalled())
  expect(toastAt(0).type).toBe('warning')
  expect(mockPending).toHaveLength(0)
})
