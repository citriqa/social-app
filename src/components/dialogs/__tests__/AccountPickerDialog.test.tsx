import {render} from '@testing-library/react-native'

import {type SessionAccount} from '#/state/session'
import type * as Dialog from '#/components/Dialog'
import {AccountPickerDialog} from '../SwitchAccount'

let mockOnSelectAccount: ((account: SessionAccount) => void) | undefined

jest.mock('#/components/Dialog', () => ({
  Outer: ({children}: {children: React.ReactNode}) => children,
  ScrollableInner: ({children}: {children: React.ReactNode}) => children,
  Handle: () => null,
  Close: () => null,
}))
jest.mock('#/components/AccountList', () => ({
  AccountList: (props: {onSelectAccount: (a: SessionAccount) => void}) => {
    mockOnSelectAccount = props.onSelectAccount
    return null
  },
}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('#/alf', () => ({atoms: new Proxy({}, {get: () => ({})})}))
jest.mock('#/lib/hooks/useAccountSwitcher', () => ({}))
jest.mock('#/state/session', () => ({}))
jest.mock('#/state/shell/logged-out', () => ({}))

const alice: SessionAccount = {
  did: 'did:plc:alice',
  handle: 'alice.test',
  service: 'https://pds.test',
}
const bob: SessionAccount = {
  did: 'did:plc:bob',
  handle: 'bob.test',
  service: 'https://pds.test',
}

function setup() {
  const close = jest.fn((callback?: () => void) => callback?.())
  const onSelectAccount = jest.fn()
  render(
    <AccountPickerDialog
      control={{close} as unknown as Dialog.DialogControlProps}
      title="Post as…"
      accounts={[alice, bob]}
      selectedDid={alice.did}
      accountLabel={account => account.handle}
      onSelectAccount={onSelectAccount}
    />,
  )
  return {close, onSelectAccount}
}

describe('AccountPickerDialog', () => {
  it('acts as another account once the dialog has closed', () => {
    const {close, onSelectAccount} = setup()
    mockOnSelectAccount!(bob)
    expect(close).toHaveBeenCalledWith(expect.any(Function))
    expect(onSelectAccount).toHaveBeenCalledWith(bob)
  })

  it('only closes when the selected account is picked again', () => {
    const {close, onSelectAccount} = setup()
    mockOnSelectAccount!(alice)
    expect(close).toHaveBeenCalledWith()
    expect(onSelectAccount).not.toHaveBeenCalled()
  })
})
