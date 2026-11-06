// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '../test-setup'

import { OtpInput } from './OtpInput'

/**
 * The behaviours EX-003 names -- auto-advance, paste, and getting back out of
 * a box you have already filled. They are easy to get subtly wrong and
 * impossible to notice from a screenshot, which is what makes them worth
 * asserting rather than looking at.
 */

function setup() {
  const onComplete = vi.fn()
  const onChange = vi.fn()
  render(<OtpInput label="Six-digit code" onChange={onChange} onComplete={onComplete} />)
  return {
    user: userEvent.setup(),
    onComplete,
    onChange,
    boxes: () => screen.getAllByRole<HTMLInputElement>('textbox'),
  }
}

describe('OtpInput', () => {
  it('labels the group and every box in it', () => {
    setup()
    expect(screen.getByRole('group', { name: 'Six-digit code' })).toBeInTheDocument()
    expect(screen.getByLabelText('Digit 1 of 6')).toBeInTheDocument()
    expect(screen.getByLabelText('Digit 6 of 6')).toBeInTheDocument()
  })

  it('starts with the caret in the first box', () => {
    const { boxes } = setup()
    expect(boxes()[0]).toHaveFocus()
  })

  it('advances as each digit is typed, and reports the code once', async () => {
    const { user, boxes, onComplete } = setup()

    await user.keyboard('12345')
    expect(boxes().map((box) => box.value)).toEqual(['1', '2', '3', '4', '5', ''])
    expect(boxes()[5]).toHaveFocus()
    expect(onComplete).not.toHaveBeenCalled()

    await user.keyboard('6')
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456')
  })

  it('ignores anything that is not a digit', async () => {
    const { user, boxes, onComplete } = setup()

    await user.keyboard('1a2')
    expect(boxes().map((box) => box.value)).toEqual(['1', '2', '', '', '', ''])
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('fills every box from a pasted code, spaces and all', async () => {
    // How the code actually arrives: selected out of an email, which is where
    // the space in "123 456" comes from.
    const { user, boxes, onComplete } = setup()

    await user.paste('123 456')
    expect(boxes().map((box) => box.value)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456')
  })

  it('takes a paste into a later box from the beginning', async () => {
    const { user, boxes, onComplete } = setup()

    await user.keyboard('12')
    await user.paste('987654')

    // Not appended at the caret: a six-digit paste is the whole code, and
    // dropping it in from box three would leave the first two stale.
    expect(boxes().map((box) => box.value)).toEqual(['9', '8', '7', '6', '5', '4'])
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('987654')
  })

  it('ignores a paste with no digits in it', async () => {
    const { user, boxes } = setup()
    await user.paste('no code here')
    expect(boxes().map((box) => box.value)).toEqual(['', '', '', '', '', ''])
  })

  it('steps back and clears when backspace lands on an empty box', async () => {
    const { user, boxes } = setup()

    await user.keyboard('123')
    // The caret sits in the empty fourth box, so this deletes the 3.
    await user.keyboard('{Backspace}')

    expect(boxes().map((box) => box.value)).toEqual(['1', '2', '', '', '', ''])
    expect(boxes()[2]).toHaveFocus()
  })

  it('clears in place when backspace lands on a filled box', async () => {
    const { user, boxes } = setup()

    await user.paste('123456')
    await user.click(boxes()[2]!)
    await user.keyboard('{Backspace}')

    expect(boxes().map((box) => box.value)).toEqual(['1', '2', '', '4', '5', '6'])
  })

  it('moves with the arrow keys', async () => {
    const { user, boxes } = setup()

    await user.keyboard('123')
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(boxes()[1]).toHaveFocus()

    await user.keyboard('{ArrowRight}')
    expect(boxes()[2]).toHaveFocus()
  })

  it('does not run off either end', async () => {
    const { user, boxes } = setup()

    await user.keyboard('{ArrowLeft}')
    expect(boxes()[0]).toHaveFocus()

    await user.paste('123456')
    await user.keyboard('{ArrowRight}')
    expect(boxes()[5]).toHaveFocus()
  })

  it('replaces a digit typed over an existing one', async () => {
    // maxLength is 2 for exactly this: at 1 the browser swallows the
    // keystroke and the box silently refuses to change.
    const { user, boxes } = setup()

    await user.paste('123456')
    await user.click(boxes()[0]!)
    await user.keyboard('9')

    expect(boxes()[0]!.value).toBe('9')
  })

  it('reports every change, so the button can enable itself', async () => {
    const { user, onChange } = setup()

    await user.keyboard('12')
    expect(onChange).toHaveBeenLastCalledWith('12')
  })

  it('accepts nothing while disabled', async () => {
    const onComplete = vi.fn()
    render(<OtpInput label="Six-digit code" onChange={vi.fn()} onComplete={onComplete} disabled />)

    await userEvent.setup().keyboard('123456')
    expect(onComplete).not.toHaveBeenCalled()
  })
})
