import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { aUser, anApiError, renderApp, signedOut } from '../test-utils'
import { SignIn } from './SignIn'

function renderSignIn() {
  signedOut()
  return renderApp(
    <Routes>
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/modules" element={<p>modules screen</p>} />
      <Route path="/change-password" element={<p>change-password screen</p>} />
      <Route path="/spell-bee" element={<p>spell bee screen</p>} />
    </Routes>,
    { route: '/sign-in' },
  )
}

function loginReturns(user = aUser()) {
  return vi
    .spyOn(api.auth, 'login')
    .mockResolvedValue({ data: { user, csrf_token: 'csrf-stub' }, meta: {} })
}

function loginFailsWith(code: string, status = 401) {
  return vi.spyOn(api.auth, 'login').mockRejectedValue(anApiError(code, status))
}

async function signIn(email = 'asha@school.example', password = 'correct horse battery') {
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(/email/i), email)
  await user.type(screen.getByLabelText(/password/i), password)
  await user.click(screen.getByRole('button', { name: /sign in/i }))
  return user
}

describe('SignIn', () => {
  it('shows the hero copy from the design document', async () => {
    renderSignIn()
    expect(await screen.findByText('Sign in to your portal')).toBeInTheDocument()
    expect(
      screen.getByText(/Handwriting and drawing evaluation, at state scale/),
    ).toBeInTheDocument()
  })

  it('does not call the API when the email is not an email', async () => {
    const login = loginReturns()
    renderSignIn()
    await signIn('not-an-email', 'something')

    expect(await screen.findByText(/Enter the email address you were given/)).toBeInTheDocument()
    expect(login).not.toHaveBeenCalled()
  })

  it('does not call the API with an empty password', async () => {
    const login = loginReturns()
    renderSignIn()

    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(/email/i), 'asha@school.example')
    await user.click(screen.getByRole('button', { name: /sign in/i }))

    expect(await screen.findByText(/Enter your password/)).toBeInTheDocument()
    expect(login).not.toHaveBeenCalled()
  })

  it('signs in and goes to Modules', async () => {
    loginReturns()
    renderSignIn()
    await signIn()

    expect(await screen.findByText('modules screen')).toBeInTheDocument()
  })

  it('sends a new account to choose a password instead', async () => {
    loginReturns(aUser({ must_change_password: true }))
    renderSignIn()
    await signIn()

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
  })

  /**
   * The distinct failures are the reason api/errors.py keeps a code for
   * each rather than one. Collapsing them is what makes someone retype a
   * correct password five times before telephoning an administrator.
   *
   * `examiner_account` is the one that is not the person's mistake at all:
   * their account is real and works, in the desktop app. "Those details do
   * not match" was the one answer that ruled that out.
   */
  it.each([
    ['invalid_credentials', /do not match/i],
    ['account_disabled', /disabled/i],
    ['rate_limited', /too many attempts/i],
    ['examiner_account', /desktop app/i],
  ])('says something specific for %s', async (code, expected) => {
    loginFailsWith(code)
    renderSignIn()
    await signIn()

    expect(await screen.findByRole('alert')).toHaveTextContent(expected)
  })

  it('stays on the form after a failure so the password can be retyped', async () => {
    loginFailsWith('invalid_credentials')
    renderSignIn()
    await signIn()

    await screen.findByRole('alert')
    expect(screen.queryByText('modules screen')).not.toBeInTheDocument()
    expect(screen.getByLabelText(/email/i)).toHaveValue('asha@school.example')
  })

  it('explains a network failure rather than blaming the password', async () => {
    vi.spyOn(api.auth, 'login').mockRejectedValue(new TypeError('Failed to fetch'))
    renderSignIn()
    await signIn()

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i)
  })

  it('returns someone to the page they were trying to open', async () => {
    // RequireAuth puts the attempted path in location.state when it bounces
    // someone to sign in. Following a deep link, then being dumped on
    // Modules after signing in, is the thing this prevents.
    loginReturns()
    signedOut()

    renderApp(
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/modules" element={<p>modules screen</p>} />
        <Route path="/spell-bee" element={<p>spell bee screen</p>} />
      </Routes>,
      { route: '/sign-in', state: { from: '/spell-bee' } },
    )

    await signIn()

    expect(await screen.findByText('spell bee screen')).toBeInTheDocument()
  })

  it('ignores the deep link when a password change is owed', async () => {
    loginReturns(aUser({ must_change_password: true }))
    signedOut()

    renderApp(
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/change-password" element={<p>change-password screen</p>} />
        <Route path="/spell-bee" element={<p>spell bee screen</p>} />
      </Routes>,
      { route: '/sign-in', state: { from: '/spell-bee' } },
    )

    await signIn()

    expect(await screen.findByText('change-password screen')).toBeInTheDocument()
  })
})
