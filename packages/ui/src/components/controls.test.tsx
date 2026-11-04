import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './Button'
import { Input, Select } from './Field'
import { NumericInput } from './NumericInput'
import { Pill } from './Pill'
import { Card } from './Card'

describe('Button', () => {
  it('defaults to type="button"', () => {
    // HTML defaults a button inside a form to type="submit", so a Cancel
    // button dropped into a form submits it. The bug only appears once
    // there is a form, and then looks like the form is broken.
    render(<Button>Cancel</Button>)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('type', 'button')
  })

  it('still allows an explicit submit', () => {
    render(<Button type="submit">Save</Button>)
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit')
  })

  it('keeps its label while loading, and blocks further presses', async () => {
    const onClick = vi.fn()
    render(
      <Button loading onClick={onClick}>
        Evaluate 11 pending
      </Button>,
    )

    const button = screen.getByRole('button', { name: /Evaluate 11 pending/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')

    await userEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does not fire when disabled', async () => {
    const onClick = vi.fn()
    render(
      <Button disabled onClick={onClick}>
        Remove
      </Button>,
    )
    await userEvent.click(screen.getByRole('button'))
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe('Input', () => {
  it('ties the label to the control', async () => {
    // getByLabelText only finds it if htmlFor and id actually match, so
    // this is the wiring test as much as the query.
    render(<Input label="School" />)
    await userEvent.type(screen.getByLabelText('School'), 'St Mary')
    expect(screen.getByLabelText('School')).toHaveValue('St Mary')
  })

  it('announces its hint and its error', () => {
    render(<Input label="Roll number" hint="As printed on the sheet" error="Already used" />)

    const input = screen.getByLabelText('Roll number')
    expect(input).toHaveAccessibleDescription(/As printed on the sheet/)
    expect(input).toHaveAccessibleDescription(/Already used/)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    // role="alert", so it is read when it appears rather than only when
    // the field is next focused.
    expect(screen.getByRole('alert')).toHaveTextContent('Already used')
  })
})

describe('Select', () => {
  it('is a real select, so the platform keyboard behaviour comes free', async () => {
    render(
      <Select label="Level">
        <option value="1">Level 1</option>
        <option value="2">Level 2</option>
      </Select>,
    )
    await userEvent.selectOptions(screen.getByLabelText('Level'), '2')
    expect(screen.getByLabelText('Level')).toHaveValue('2')
  })
})

function NumericHarness(props: {
  min?: number
  max?: number
  decimals?: number
  onCommit?: (value: number | null) => void
}) {
  const [value, setValue] = useState('')
  return (
    <NumericInput
      label="Mark"
      value={value}
      onValueChange={setValue}
      {...(props.min !== undefined ? { min: props.min } : {})}
      {...(props.max !== undefined ? { max: props.max } : {})}
      {...(props.decimals !== undefined ? { decimals: props.decimals } : {})}
      {...(props.onCommit ? { onCommit: props.onCommit } : {})}
    />
  )
}

describe('NumericInput', () => {
  it('is a text box with a numeric keypad, never type="number"', () => {
    // type="number" brings spinners, silently edits on scroll, and reads
    // back as "" for any text that is not a valid number -- so a typo and
    // an empty field look identical to the code.
    render(<NumericHarness />)
    const input = screen.getByLabelText('Mark')
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('inputmode', 'numeric')
  })

  it('asks for the decimal keypad when decimals are allowed', () => {
    render(<NumericHarness decimals={1} />)
    expect(screen.getByLabelText('Mark')).toHaveAttribute('inputmode', 'decimal')
  })

  it('refuses everything that is not a digit', async () => {
    render(<NumericHarness />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '1a2-b3')
    expect(input).toHaveValue('123')
  })

  it('refuses a decimal point when decimals are not allowed', async () => {
    render(<NumericHarness />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '12.5')
    expect(input).toHaveValue('125')
  })

  it('keeps only the first decimal point', async () => {
    render(<NumericHarness decimals={2} />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '1.2.3')
    expect(input).toHaveValue('1.23')
  })

  it('clamps on blur, not while typing', async () => {
    // Clamping per keystroke makes it impossible to replace "100" with "9"
    // in a field capped at 50: deleting the 1 leaves "00", and the field
    // fights back before you can finish.
    const onCommit = vi.fn()
    render(<NumericHarness max={50} onCommit={onCommit} />)
    const input = screen.getByLabelText('Mark')

    await userEvent.type(input, '100')
    expect(input).toHaveValue('100')

    await userEvent.tab()
    expect(input).toHaveValue('50')
    expect(onCommit).toHaveBeenCalledWith(50)
  })

  it('clamps up to the minimum', async () => {
    const onCommit = vi.fn()
    render(<NumericHarness min={5} onCommit={onCommit} />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '2')
    await userEvent.tab()
    expect(onCommit).toHaveBeenCalledWith(5)
  })

  it('rounds to the allowed number of decimals', async () => {
    const onCommit = vi.fn()
    render(<NumericHarness decimals={1} onCommit={onCommit} />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '3.5')
    await userEvent.tab()
    expect(onCommit).toHaveBeenCalledWith(3.5)
  })

  it('commits null for an empty field rather than zero', async () => {
    // "No mark yet" and "a mark of zero" are different things, and on a
    // handwriting sheet the difference is a child's result.
    const onCommit = vi.fn()
    render(<NumericHarness onCommit={onCommit} />)
    const input = screen.getByLabelText('Mark')
    await userEvent.click(input)
    await userEvent.tab()
    expect(onCommit).toHaveBeenCalledWith(null)
  })

  it('does not leave a lone decimal point behind', async () => {
    const onCommit = vi.fn()
    render(<NumericHarness decimals={1} onCommit={onCommit} />)
    const input = screen.getByLabelText('Mark')
    await userEvent.type(input, '.')
    await userEvent.tab()
    expect(input).toHaveValue('')
    expect(onCommit).toHaveBeenCalledWith(null)
  })
})

describe('Pill and Card', () => {
  it('never carries meaning in colour alone', () => {
    // Principle 4 says colour means something; accessibility says it
    // cannot be the only thing that does. The label has to say it too.
    render(<Pill tone="warning">Needs a person</Pill>)
    expect(screen.getByText('Needs a person')).toBeInTheDocument()
  })

  it('gives a card title a heading role', () => {
    // Cards are the section headings on most screens. Without a real
    // heading, a screen-reader user walks the page line by line.
    render(<Card title="Pending human check">body</Card>)
    expect(screen.getByRole('heading', { name: 'Pending human check' })).toBeInTheDocument()
  })
})
