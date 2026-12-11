import {createRef} from 'react'

import {type AutocompleteRef, createSuggestion} from './Autocomplete'

let mockModerationOpts: object | undefined

jest.mock('#/state/preferences/moderation-opts', () => ({
  useModerationOpts: () => mockModerationOpts,
}))
jest.mock('#/alf', () => ({
  atoms: new Proxy({}, {get: () => ({})}),
  useTheme: () => ({atoms: new Proxy({}, {get: () => ({})}), palette: {}}),
}))
jest.mock('#/components/ProfileCard', () => ({
  Header: () => null,
  Avatar: () => null,
  NameAndHandle: () => null,
}))
jest.mock('#/components/Typography', () => {
  const {Text} =
    jest.requireActual<typeof import('react-native')>('react-native')
  return {Text}
})
jest.mock('tippy.js', () => () => [{destroy: jest.fn(), setProps: jest.fn()}])
// Renders the popup's list in place of the editor's renderer.
jest.mock('@tiptap/react', () => {
  const {createElement, createRef: makeRef} =
    jest.requireActual<typeof import('react')>('react')
  const {render: renderList} = jest.requireActual<
    typeof import('@testing-library/react-native')
  >('@testing-library/react-native')
  return {
    ReactRenderer: class {
      ref: unknown
      element = {}
      private listRef = makeRef<unknown>()
      constructor(
        component: React.ComponentType<object>,
        {props}: {props: object},
      ) {
        const {i18n} =
          jest.requireActual<typeof import('@lingui/core')>('@lingui/core')
        const {I18nProvider} =
          jest.requireActual<typeof import('@lingui/react')>('@lingui/react')
        i18n.loadAndActivate({locale: 'en', messages: {}})
        renderList(
          createElement(
            I18nProvider,
            {i18n},
            createElement(component, {...props, ref: this.listRef} as object),
          ),
        )
        this.ref = this.listRef.current
      }
      updateProps() {}
      destroy() {}
    },
  }
})

const profile = {did: 'did:plc:bob', handle: 'bob.test'}

function open(items: (typeof profile)[]) {
  const autocompleteRef = createRef<AutocompleteRef>()
  const renderer = createSuggestion({
    autocomplete: () => Promise.resolve(items as never),
    autocompleteRef,
  }).render!()
  renderer.onStart!({
    items,
    query: 'b',
    command: jest.fn(),
    editor: {},
    clientRect: null,
  } as never)
  return (key: string) => renderer.onKeyDown!({event: {key}} as never)
}

beforeEach(() => {
  mockModerationOpts = {}
})

it('takes Enter and Tab to choose a suggestion', () => {
  const press = open([profile])
  expect(press('Enter')).toBe(true)
  expect(press('Tab')).toBe(true)
})

it('leaves keys alone while nothing is shown', () => {
  mockModerationOpts = undefined
  const press = open([profile])
  expect(press('Enter')).toBe(false)
  expect(press('Tab')).toBe(false)
  expect(press('ArrowDown')).toBe(false)
})

it('leaves keys alone when there is nothing to choose', () => {
  const press = open([])
  expect(press('Enter')).toBe(false)
  expect(press('ArrowDown')).toBe(false)
})
