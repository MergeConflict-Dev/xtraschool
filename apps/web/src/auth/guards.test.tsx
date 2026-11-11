import { screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import type * as RolesModule from './roles'

import { aUser, renderApp, signedInAs, signedOut } from '../test-utils'
import { RedirectIfSignedIn, RequireAuth, RequireRole } from './guards'

function Guarded() {
  return (
    <Routes>
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
      <Route path="/change-password" element={<p>change-password screen</p>} />
      <Route element={<RequireAuth />}>
        <Route path="/modules" element={<p>modules screen</p>} />
        <Route element={<RequireRole allow={['admin']} />}>
          <Route path="/admin/users" element={<p>users screen</p>} />
        </Route>
      </Route>
    </Routes>
  )
}

describe('RequireAuth', () => {
  it('sends someone with no session to sign in', async () => {
    signedOut()
    renderApp(<Guarded />, { route: '/modules' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
  })

  it('lets a signed-in user through', async () => {
    signedInAs()
    renderApp(<Guarded />, { route: '/modules' })

    expect(await screen.findByText('modules screen')).toBeInTheDocument()
  })

  it('shows neither screen while the session is still unknown', () => {
    // A pending /auth/me. Without the third state the sign-in screen flashes
    // on every reload for someone who is signed in.
    signedInAs()
    renderApp(<Guarded />, { route: '/modules' })

    expect(screen.queryByText('sign-in screen')).not.toBeInTheDocument()
    expect(screen.queryByText('modules screen')).not.toBeInTheDocument()
  })

  it('diverts an account that still owes a password change', async () => {
    signedInAs(aUser({ must_change_password: true }))
    renderApp(<Guarded />, { route: '/modules' })

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
  })

  it('treats an API that is down as signed out rather than hanging', async () => {
    // Not a 401 — a network failure. There is still nothing to render, and
    // the sign-in screen is where the real error can be reported.
    vi.spyOn((await import('../api/client')).api.auth, 'me').mockRejectedValue(
      new TypeError('Failed to fetch'),
    )

    renderApp(<Guarded />, { route: '/modules' })

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
  })
})

describe('RequireRole', () => {
  it('admits a role on the list', async () => {
    signedInAs()
    renderApp(<Guarded />, { route: '/admin/users' })

    expect(await screen.findByText('users screen')).toBeInTheDocument()
  })

  it('turns away a role that is not, without showing the page first', async () => {
    vi.doMock('./roles', async () => {
      const actual = await vi.importActual<typeof RolesModule>('./roles')
      return { ...actual, roleOf: () => 'viewer' as const }
    })
    vi.resetModules()

    const { RequireAuth: Auth, RequireRole: Role } = await import('./guards')
    const { renderApp: render2, signedInAs: signed } = await import('../test-utils')
    signed()

    render2(
      <Routes>
        <Route path="/sign-in" element={<p>sign-in screen</p>} />
        <Route element={<Auth />}>
          <Route path="/modules" element={<p>modules screen</p>} />
          <Route element={<Role allow={['admin']} />}>
            <Route path="/admin/users" element={<p>users screen</p>} />
          </Route>
        </Route>
      </Routes>,
      { route: '/admin/users' },
    )

    await waitFor(() => expect(screen.getByText('modules screen')).toBeInTheDocument())
    expect(screen.queryByText('users screen')).not.toBeInTheDocument()

    vi.doUnmock('./roles')
    vi.resetModules()
  })
})

describe('RedirectIfSignedIn', () => {
  it('keeps a signed-in user off the sign-in screen', async () => {
    signedInAs()
    renderApp(
      <Routes>
        <Route
          path="/sign-in"
          element={
            <RedirectIfSignedIn>
              <p>sign-in screen</p>
            </RedirectIfSignedIn>
          }
        />
        <Route path="/modules" element={<p>modules screen</p>} />
      </Routes>,
      { route: '/sign-in' },
    )

    expect(await screen.findByText('modules screen')).toBeInTheDocument()
  })

  it('sends them to the password change instead when they owe one', async () => {
    signedInAs(aUser({ must_change_password: true }))
    renderApp(
      <Routes>
        <Route
          path="/sign-in"
          element={
            <RedirectIfSignedIn>
              <p>sign-in screen</p>
            </RedirectIfSignedIn>
          }
        />
        <Route path="/change-password" element={<p>change-password screen</p>} />
      </Routes>,
      { route: '/sign-in' },
    )

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
  })
})
