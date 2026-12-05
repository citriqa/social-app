import {type PropsWithChildren} from 'react'
import {setupI18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, screen} from '@testing-library/react-native'

import {
  useAppviewClient,
  usePublicAppviewClient,
  useSession,
} from '#/state/session'
import {AccountList} from '#/components/AccountList'

jest.mock('#/state/session', () => ({
  isAccountSignedIn: () => true,
  useAppviewClient: jest.fn(),
  useGetAccountClients: () => () => Promise.reject(new Error('unused')),
  usePublicAppviewClient: jest.fn(),
  useSession: jest.fn(),
}))
jest.mock('#/state/queries/unstable-profile-cache', () => ({
  useUnstableProfileViewCache: () => ({getUnstableProfile: () => undefined}),
}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({atoms: new Proxy({}, {get: () => ({})}), palette: {}}),
}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/components/Button', () => ({
  Button: ({
    children,
  }: {
    children: (state: {hovered: boolean; pressed: boolean}) => React.ReactNode
  }) => children({hovered: false, pressed: false}),
}))
jest.mock('#/view/com/util/UserAvatar', () => ({UserAvatar: () => null}))
jest.mock('#/components/ProfileBadges', () => ({ProfileBadges: () => null}))
jest.mock('#/features/liveNow', () => ({
  useActorStatus: () => ({isActive: false}),
}))
/*
 * The profile queries module reaches much of the app through these, none of
 * which the list's query uses.
 */
jest.mock('#/analytics', () => ({}))
jest.mock('#/components/Toast', () => ({}))
jest.mock('#/lib/api', () => ({}))
jest.mock('#/state/cache/profile-shadow', () => ({}))
jest.mock('#/state/queries/messages/list-conversations', () => ({}))
jest.mock('#/state/queries/post-feed', () => ({}))
jest.mock('#/state/shell/progress-guide', () => ({}))

const alice = {
  did: 'did:plc:alice',
  handle: 'alice.test',
  service: 'https://pds.test',
}
const bob = {
  did: 'did:plc:bob',
  handle: 'bob.test',
  service: 'https://pds.test',
}

function setup({
  signedIn,
  picker,
}: {
  signedIn: boolean
  /** Rendered as the act-as pickers do, for a subset of the accounts. */
  picker?: {accounts: (typeof alice)[]}
}) {
  const queryClient = new QueryClient({
    defaultOptions: {queries: {gcTime: Infinity, retry: false}},
  })
  const profiles = {
    profiles: [
      {did: alice.did, handle: alice.handle, displayName: 'Alice'},
      {did: bob.did, handle: bob.handle, displayName: 'Bob'},
    ],
  }
  const publicClient = {
    call: jest.fn((_method, {actors}: {actors: string[]}) =>
      Promise.resolve({
        profiles: profiles.profiles.filter(p => actors.includes(p.did)),
      }),
    ),
  }
  const sessionClient = {
    call: jest.fn((_method, {actor}: {actor: string}) =>
      Promise.resolve(profiles.profiles.find(p => p.did === actor)),
    ),
  }
  // logged out, the session's appview client is the public one
  const appviewClient = signedIn ? sessionClient : publicClient
  jest.mocked(useAppviewClient).mockReturnValue(appviewClient as never)
  jest.mocked(usePublicAppviewClient).mockReturnValue(publicClient as never)
  jest.mocked(useSession).mockReturnValue({
    accounts: [alice, bob],
    currentAccount: signedIn ? alice : undefined,
    hasSession: signedIn,
  } as never)
  const i18n = setupI18n({locale: 'en', messages: {en: {}}})
  const wrapper = ({children}: PropsWithChildren) => (
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </I18nProvider>
  )
  render(
    picker ? (
      <AccountList
        accounts={picker.accounts as never}
        accountLabel={account => `Like as ${account.handle}`}
        onSelectAccount={jest.fn()}
        pendingDid={null}
      />
    ) : (
      <AccountList
        onSelectAccount={jest.fn()}
        onSelectOther={jest.fn()}
        pendingDid={null}
      />
    ),
    {wrapper},
  )
  return {queryClient, appviewClient, publicClient}
}

beforeEach(() => jest.clearAllMocks())

describe('AccountList', () => {
  it('loads the current account’s profile through its session and the others’ without it', async () => {
    const {queryClient, appviewClient, publicClient} = setup({signedIn: true})

    expect(await screen.findByText('Alice')).toBeTruthy()
    expect(await screen.findByText('Bob')).toBeTruthy()
    expect(appviewClient.call).toHaveBeenCalledTimes(1)
    expect(appviewClient.call).toHaveBeenCalledWith(expect.anything(), {
      actor: alice.did,
    })
    expect(publicClient.call).toHaveBeenCalledTimes(1)
    expect(publicClient.call).toHaveBeenCalledWith(expect.anything(), {
      actors: [bob.did],
    })
    // The current account's is the one a profile edit refreshes.
    expect(queryClient.getQueryData(['profile', alice.did])).toBeDefined()
    // public views must stay out of the signed-in profile caches
    expect(queryClient.getQueriesData({queryKey: ['profiles']})).toEqual([])
    expect(queryClient.getQueryData(['profile', bob.did])).toBeUndefined()
  })

  it('loads the profiles of an account picker without the current account session', async () => {
    const {appviewClient, publicClient} = setup({
      signedIn: true,
      picker: {accounts: [bob]},
    })

    expect(await screen.findByText('Bob')).toBeTruthy()
    expect(publicClient.call).toHaveBeenCalledTimes(1)
    expect(publicClient.call).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({actors: [bob.did]}),
    )
    // Only the current account's own profile is read through its session.
    expect(appviewClient.call).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({actor: bob.did}),
    )
  })

  it('loads profiles when logged out', async () => {
    const {publicClient} = setup({signedIn: false})

    expect(await screen.findByText('Alice')).toBeTruthy()
    expect(screen.getByText('Bob')).toBeTruthy()
    expect(publicClient.call).toHaveBeenCalledTimes(1)
    expect(publicClient.call).toHaveBeenCalledWith(expect.anything(), {
      actors: [alice.did, bob.did],
    })
  })
})
