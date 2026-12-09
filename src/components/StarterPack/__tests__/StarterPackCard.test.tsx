import {i18n} from '@lingui/core'
import {I18nProvider} from '@lingui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {render, renderHook, screen} from '@testing-library/react-native'

import {
  Card,
  useStarterPackLink,
} from '#/components/StarterPack/StarterPackCard'
import {ViewerAccountProvider} from '#/features/actAsOtherAccount/ViewerAccount'
import type * as bsky from '#/types/bsky'

/*
 * Shown as another account, such as a link preview in the composer posting
 * as it, a starter pack is that account's view: "by you" means that account,
 * and the view is not cached for the current account.
 */

const mockPrecacheStarterPack = jest.fn()
jest.mock('#/state/session', () => ({
  useSession: () => ({currentAccount: {did: 'did:plc:current'}}),
}))
jest.mock('#/state/queries/starter-packs', () => ({
  precacheStarterPack: (...args: unknown[]) => mockPrecacheStarterPack(...args),
}))
jest.mock('#/state/queries/resolve-uri', () => ({
  precacheResolvedUri: () => {},
}))
jest.mock('#/lib/strings/starter-pack', () => ({
  getStarterPackOgCard: () => '',
}))
jest.mock('#/alf', () => {
  const styles = new Proxy({}, {get: () => ({})})
  return {atoms: styles, useTheme: () => ({atoms: styles, palette: styles})}
})
jest.mock('#/components/icons/StarterPack', () => ({
  StarterPackMultiPathLarge: () => null,
}))
jest.mock('#/components/Link', () => ({Link: () => null}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})

const starterPack = {
  $type: 'app.bsky.graph.defs#starterPackViewBasic',
  uri: 'at://did:plc:reader/app.bsky.graph.starterpack/pack',
  cid: 'bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a',
  record: {
    $type: 'app.bsky.graph.starterpack',
    name: 'Pack',
    list: 'at://did:plc:reader/app.bsky.graph.list/list',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  creator: {did: 'did:plc:reader', handle: 'reader.test'},
  indexedAt: '2026-01-01T00:00:00.000Z',
} as bsky.starterPack.AnyStarterPackView

i18n.loadAndActivate({locale: 'en', messages: {}})

function Wrapper({
  viewer,
  children,
}: {
  viewer?: `did:plc:${string}`
  children: React.ReactNode
}) {
  const content = viewer ? (
    <ViewerAccountProvider accountDid={viewer} handle="viewer.test">
      {children}
    </ViewerAccountProvider>
  ) : (
    children
  )
  return (
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider i18n={i18n}>{content}</I18nProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => mockPrecacheStarterPack.mockReset())

describe('Card', () => {
  it('names the creator as the current account sees it', () => {
    render(
      <Wrapper>
        <Card starterPack={starterPack} />
      </Wrapper>,
    )
    expect(screen.getByText(/^Starter Pack by .*@reader\.test/)).toBeTruthy()
  })

  it('is “by you” for the account it is shown to', () => {
    render(
      <Wrapper viewer="did:plc:reader">
        <Card starterPack={starterPack} />
      </Wrapper>,
    )
    expect(screen.getByText('Starter Pack by you')).toBeTruthy()
  })
})

describe('useStarterPackLink', () => {
  it('precaches the current account’s view', () => {
    const {result} = renderHook(() => useStarterPackLink({view: starterPack}), {
      wrapper: ({children}) => <Wrapper>{children}</Wrapper>,
    })
    result.current.precache()
    expect(mockPrecacheStarterPack).toHaveBeenCalled()
  })

  it('does not cache another account’s view', () => {
    const {result} = renderHook(() => useStarterPackLink({view: starterPack}), {
      wrapper: ({children}) => (
        <Wrapper viewer="did:plc:reader">{children}</Wrapper>
      ),
    })
    result.current.precache()
    expect(mockPrecacheStarterPack).not.toHaveBeenCalled()
  })
})
