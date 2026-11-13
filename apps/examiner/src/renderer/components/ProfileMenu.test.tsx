// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '../test-setup'

import { ProfileMenu } from './ProfileMenu'
import { ThemeSwitch } from './ThemeSwitch'

/**
 * What the menu has to get right: it hides the account details until they
 * are asked for, it lets go of the pointer *and* the keyboard, and it holds
 * nothing but the account. A menu that only closes one way strands half the
 * people using it, and that is invisible in a screenshot.
 */

const EXAMINER = { id: 'u-1', name: 'Priya Raghavan', email: 'priya@example.school' }
const DEVICE = { id: 'd-1', name: 'HALL-LAPTOP-2', platform: 'Windows 10.0.26200' }

function setup(overrides: Partial<Parameters<typeof ProfileMenu>[0]> = {}) {
  const props = {
    examiner: EXAMINER,
    device: DEVICE,
    onSignOut: vi.fn(),
    signingOut: false,
    ...overrides,
  }
  render(
    <div>
      <button type="button">Somewhere else</button>
      <ProfileMenu {...props} />
    </div>,
  )
  return {
    user: userEvent.setup(),
    ...props,
    button: () => screen.getByRole('button', { name: /Account: Priya Raghavan/ }),
  }
}

describe('ProfileMenu', () => {
  it('shows the initials and keeps the details away until asked', () => {
    setup()
    expect(screen.getByText('PR')).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.queryByText('priya@example.school')).not.toBeInTheDocument()
  })

  it('opens onto the account and the way out', async () => {
    const { user, button } = setup()
    await user.click(button())

    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByText('priya@example.school')).toBeInTheDocument()
    // The computer, because an examiner on the phone to support is asked
    // which one they are on.
    expect(screen.getByText('HALL-LAPTOP-2')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument()
    expect(button()).toHaveAttribute('aria-expanded', 'true')
  })

  it('holds nothing but the account', async () => {
    // The three that moved out: appearance to the bar beside this, where
    // its state shows; diagnostics to the end of the word list; signing out
    // everywhere to the diagnostics card, away from the ordinary one.
    const { user, button } = setup()
    await user.click(button())

    expect(screen.queryByRole('menuitem', { name: /appearance/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /diagnostics/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /everywhere/i })).not.toBeInTheDocument()
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
  })

  it('closes on a click outside', async () => {
    const { user, button } = setup()
    await user.click(button())
    await user.click(screen.getByRole('button', { name: 'Somewhere else' }))

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes on Escape, so a keyboard user is not trapped', async () => {
    const { user, button } = setup()
    await user.click(button())
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('signs out and shuts', async () => {
    const { user, button, onSignOut } = setup()
    await user.click(button())
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }))

    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('blocks a second press while one is in flight', async () => {
    // The label stays and a spinner joins it, rather than the text being
    // swapped out: a button that changes width mid-click moves under the
    // pointer that is still on it.
    const { user, button } = setup({ signingOut: true })
    await user.click(button())

    const out = screen.getByRole('menuitem', { name: 'Sign out' })
    expect(out).toBeDisabled()
    expect(out).toHaveAttribute('aria-busy', 'true')
  })
})

describe('ThemeSwitch', () => {
  it('says which appearance is in force', () => {
    const { rerender } = render(<ThemeSwitch dark={false} onToggle={vi.fn()} />)
    expect(screen.getByRole('switch', { name: 'Dark appearance' })).not.toBeChecked()

    rerender(<ThemeSwitch dark onToggle={vi.fn()} />)
    expect(screen.getByRole('switch', { name: 'Dark appearance' })).toBeChecked()
  })

  it('asks for the other one when pressed', async () => {
    const onToggle = vi.fn()
    const user = userEvent.setup()
    render(<ThemeSwitch dark={false} onToggle={onToggle} />)

    await user.click(screen.getByRole('switch', { name: 'Dark appearance' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
