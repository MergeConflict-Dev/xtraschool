import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { aUser, renderApp, signedInAs } from '../test-utils'
import { AppHeader } from './AppHeader'

/**
 * Behind RequireAuth, as it is in App.tsx. The header reads the signed-in
 * session directly and throws without one — rendering it bare would be
 * testing a state the app cannot reach.
 */
function renderHeader(user = aUser()) {
  signedInAs(user)
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route
          path="/modules"
          element={<AppHeader crumbs={[{ label: 'Modules', to: '/modules' }]} />}
        />
      </Route>
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
    </Routes>,
    { route: '/modules' },
  )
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

describe('the account menu', () => {
  it('shows the name and the role without being opened', async () => {
    renderHeader(aUser({ name: 'Asha Venkatesh' }))

    expect(await screen.findByText('Asha Venkatesh')).toBeInTheDocument()
    expect(screen.getByText('Administrator')).toBeInTheDocument()
  })

  it('opens, shows the email, and closes again on Escape', async () => {
    renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /asha venkatesh/i }))
    expect(screen.getByText('asha@school.example')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByText('asha@school.example')).not.toBeInTheDocument()
  })

  it('signs out through the API', async () => {
    const logout = vi.spyOn(api.auth, 'logout').mockResolvedValue({ data: { ok: true }, meta: {} })

    renderHeader()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /asha venkatesh/i }))
    await user.click(screen.getByRole('menuitem', { name: /sign out/i }))

    expect(logout).toHaveBeenCalled()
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
 * PT-002 put the users screen behind a role-guarded route, and the account
 * menu is the only way to it. A link that bounces the person who clicks it
 * back to Modules is worse than no link, so it is only rendered for the
 * role that can open it.
 */
describe('the link to users and privileges', () => {
  it('is in the account menu for an administrator', async () => {
    renderHeader(aUser({ roles: ['admin'] }))
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /asha venkatesh/i }))
    expect(screen.getByRole('menuitem', { name: /users and privileges/i })).toHaveAttribute(
      'href',
      '/admin/users',
    )
  })

  it('is absent for everybody else', async () => {
    renderHeader(aUser({ roles: ['organiser'] }))
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /asha venkatesh/i }))
    expect(screen.queryByRole('menuitem', { name: /users and privileges/i })).toBeNull()
  })
})
