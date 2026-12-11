import {getInertProps} from '#/components/Inert'

jest.mock('#/env', () => ({IS_WEB: true}))

describe('getInertProps on web', () => {
  it('takes the view out of keyboard focus, and back', () => {
    const element = {toggleAttribute: jest.fn()}

    getInertProps(true).ref?.(element)
    expect(element.toggleAttribute).toHaveBeenLastCalledWith('inert', true)

    getInertProps(false).ref?.(element)
    expect(element.toggleAttribute).toHaveBeenLastCalledWith('inert', false)
  })
})
