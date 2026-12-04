import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { SearchSelect, type SearchSelectOption } from './SearchSelect'

const SCHOOLS: SearchSelectOption[] = [
  { value: '', label: 'All schools' },
  ...Array.from({ length: 30 }, (_, i) => ({
    value: `s-${String(i)}`,
    label: i === 7 ? 'Air Force School, Yelahanka' : `School number ${String(i)}`,
  })),
]

function Harness({
  options = SCHOOLS,
  onChange = vi.fn(),
}: {
  options?: SearchSelectOption[]
  onChange?: (value: string) => void
}) {
  const [value, setValue] = useState('')
  return (
    <SearchSelect
      label="School"
      value={value}
      options={options}
      searchPlaceholder="Search schools"
      onChange={(next) => {
        setValue(next)
        onChange(next)
      }}
    />
  )
}

describe('SearchSelect', () => {
  it('narrows a long list as you type, and picks with a click', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'School' }))
    await user.type(screen.getByRole('combobox', { name: 'Search schools' }), 'air force')

    // The match, and "All schools", which is how a filter is cleared.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'All schools',
      'Air Force School, Yelahanka',
    ])
    await user.click(screen.getByRole('option', { name: 'Air Force School, Yelahanka' }))

    expect(onChange).toHaveBeenCalledWith('s-7')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'School' })).toHaveTextContent('Air Force School')
  })

  it('is driven by the keyboard: arrows move, Enter picks, Escape leaves it as it was', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const user = userEvent.setup()
    const trigger = screen.getByRole('button', { name: 'School' })

    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.keyboard('number 1{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenCalledWith('s-1')
    expect(trigger).toHaveFocus()

    await user.keyboard('{ArrowDown}{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('says so when nothing matches', async () => {
    render(<Harness />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'School' }))
    await user.type(screen.getByRole('combobox'), 'zzz')
    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument()
  })

  it('opens a short list without a search box', async () => {
    render(
      <Harness
        options={[
          { value: '', label: 'All states' },
          { value: 'KA', label: 'Karnataka' },
        ]}
      />,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'School' }))
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })
})
