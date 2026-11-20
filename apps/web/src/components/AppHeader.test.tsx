import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { aUser, renderApp, signedInAs } from '../test-utils'
import { Shell } from './Shell'

/** jsdom has no matchMedia; the shell asks it whether the screen is wide. */
function screenIs(width: 'wide' | 'narrow') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: width === 'wide',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  })
}

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia')
  window.localStorage.clear()
})

/**
 * The whole shell, behind RequireAuth as it is in App.tsx: the header and
 * the sidebar both read the signed-in session and throw without one.
 */
function renderHeader(user = aUser(), width: 'wide' | 'narrow' = 'wide') {
  screenIs(width)
  signedInAs(user)
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route path="/modules" element={<p>modules page</p>} />
          <Route path="/spell-bee" element={<p>spell bee page</p>} />
        </Route>
      </Route>
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
    </Routes>,
    { route: '/modules' },
  )
}

function sidebar() {
  return screen.findByRole('complementary', { name: 'Main', hidden: true })
}

describe('the theme toggle', () => {
  it('cycles light → dark → system and writes it to the document', async () => {
    renderHeader()
    const user = userEvent.setup()

    const toggle = await screen.findByRole('button', { name: /switch to dark/i })
    await user.click(toggle)
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')

    await user.click(screen.getByRole('button', { name: /switch to system/i }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'system')

    await user.click(screen.getByRole('button', { name: /switch to light/i }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
  })

  it('remembers the choice, which is what DESIGN.md 2.1 asks for', async () => {
    renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /switch to dark/i }))
    expect(window.localStorage.getItem('extraschool:theme')).toBe('dark')
  })

  it('names the current theme as well as the next one, for a screen reader', async () => {
    renderHeader()
    expect(await screen.findByRole('button', { name: /theme: light/i })).toBeInTheDocument()
  })
})

describe('the account, at the foot of the sidebar', () => {
  it('shows the name and the role without being opened', async () => {
    renderHeader(aUser({ name: 'Asha Venkatesh' }))
    const side = await sidebar()

    expect(within(side).getByText('Asha Venkatesh')).toBeInTheDocument()
    expect(within(side).getByText('Administrator')).toBeInTheDocument()
  })

  it('opens, shows the email and Change password, and closes on Escape', async () => {
    renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /asha venkatesh/i }))
    expect(screen.getByText('asha@school.example')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /change password/i })).toHaveAttribute(
      'href',
      '/change-password',
    )

    await user.keyboard('{Escape}')
    expect(screen.queryByText('asha@school.example')).not.toBeInTheDocument()
  })

  it('signs out through the API, from its own button', async () => {
    const logout = vi.spyOn(api.auth, 'logout').mockResolvedValue({ data: { ok: true }, meta: {} })
    renderHeader()

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(logout).toHaveBeenCalled()
  })
})

describe('the sidebar', () => {
  it('lists the modules and marks the one you are in', async () => {
    renderHeader()
    const user = userEvent.setup()
    const side = await sidebar()

    expect(within(side).getByRole('link', { name: 'Evaluations' })).toHaveAttribute(
      'href',
      '/evaluations',
    )
    await user.click(within(side).getByRole('link', { name: 'Spell Bee' }))
    expect(await screen.findByText('spell bee page')).toBeInTheDocument()
    expect(within(side).getByRole('link', { name: 'Spell Bee' })).toHaveClass('active')
  })

  it('folds to a rail of icons on a wide screen, and remembers it', async () => {
    const { unmount } = renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Close the side panel' }))
    const side = await sidebar()
    expect(side).toHaveAttribute('data-rail')
    // No words in the rail, so each icon carries its name.
    expect(within(side).getByRole('link', { name: 'Spell Bee' })).toHaveAttribute(
      'title',
      'Spell Bee',
    )
    unmount()

    renderHeader()
    expect(await screen.findByRole('button', { name: 'Open the side panel' })).toBeInTheDocument()
  })

  it('slides in over the page on a phone, and goes when a page is chosen', async () => {
    renderHeader(aUser(), 'narrow')
    const user = userEvent.setup()
    const side = await sidebar()
    expect(side).not.toHaveAttribute('data-open')

    await user.click(screen.getByRole('button', { name: 'Open the side panel' }))
    expect(side).toHaveAttribute('data-open')

    await user.click(within(side).getByRole('link', { name: 'Spell Bee' }))
    expect(side).not.toHaveAttribute('data-open')
  })
})

describe('the placeholder tools', () => {
  /**
   * Search and the bell have nothing behind them yet. They say so instead of
   * swallowing the click — a control that does nothing reads as broken,
   * which generates a bug report; one that explains itself does not.
   */
  it('tells you search is not here yet rather than doing nothing', async () => {
    renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /search/i }))
    expect(screen.getByRole('status')).toHaveTextContent(/evaluations module/i)
  })

  it('answers ⌘K, so the shortcut is not silently dead', async () => {
    renderHeader()
    const user = userEvent.setup()

    await screen.findByRole('button', { name: /search/i })
    await user.keyboard('{Meta>}k{/Meta}')

    expect(screen.getByRole('status')).toHaveTextContent(/evaluations module/i)
  })

  it('answers Ctrl+K too, for the people not on a Mac', async () => {
    renderHeader()
    const user = userEvent.setup()

    await screen.findByRole('button', { name: /search/i })
    await user.keyboard('{Control>}k{/Control}')

    expect(screen.getByRole('status')).toHaveTextContent(/evaluations module/i)
  })
})

/**
 * PT-002 put the users screen behind a role-guarded route. A link that
 * bounces the person who clicks it back to Modules is worse than no link,
 * so it is only rendered for the role that can open it.
 */
describe('the link to users and privileges', () => {
  it('is in the sidebar for an administrator', async () => {
    renderHeader(aUser({ roles: ['admin'] }))
    expect(await screen.findByRole('link', { name: /users and privileges/i })).toHaveAttribute(
      'href',
      '/admin/users',
    )
  })

  it('is absent for everybody else', async () => {
    renderHeader(aUser({ roles: ['organiser'] }))
    await sidebar()
    expect(screen.queryByRole('link', { name: /users and privileges/i })).toBeNull()
  })
})
