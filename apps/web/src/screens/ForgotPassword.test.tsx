import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { anApiError, renderApp, signedOut } from '../test-utils'
import { ForgotPassword } from './ForgotPassword'

function renderForgot() {
  signedOut()
  return renderApp(
    <Routes>
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
    </Routes>,
    { route: '/forgot-password' },
  )
}

function requestAccepted() {
  return vi.spyOn(api.auth, 'requestReset').mockResolvedValue({ data: {}, meta: {} })
}

async function ask(email = 'asha@school.example') {
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(/email/i), email)
  await user.click(screen.getByRole('button', { name: /email me a link/i }))
  return user
}

describe('ForgotPassword', () => {
  it('does not call the API when the email is not an email', async () => {
    const request = requestAccepted()
    renderForgot()
    await ask('not-an-email')

    expect(await screen.findByText(/Enter the email address you sign in with/)).toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
  })

  it('asks the API for a link', async () => {
    const request = requestAccepted()
    renderForgot()
    await ask()

    expect(request).toHaveBeenCalledWith({ requestBody: { email: 'asha@school.example' } })
  })

  /**
   * The security property, and the only reason this screen has two states.
   *
   * `/auth/reset/request` answers 202 for an unknown address exactly as it
   * does for a real send, so a confirmation that said "we have emailed you"
   * would turn the screen into a way to ask whether a given teacher has an
   * account here. It has to stay conditional.
   */
  it('does not claim an email was sent', async () => {
    requestAccepted()
    renderForgot()
    await ask('stranger@elsewhere.example')

    const confirmation = await screen.findByText(/has an account here/i)
    expect(confirmation).toHaveTextContent(/^If /)
    expect(screen.queryByText(/we have sent|we've sent|check your inbox for/i)).toBeNull()
  })

  it('echoes the address back so a typo is visible', async () => {
    requestAccepted()
    renderForgot()
    await ask('ahsa@school.example')

    expect(await screen.findByText('ahsa@school.example')).toBeInTheDocument()
  })

  it('stops offering the form once the request is in', async () => {
    requestAccepted()
    renderForgot()
    await ask()

    await screen.findByText('Check your email')
    expect(screen.queryByRole('button', { name: /email me a link/i })).toBeNull()
  })

  it('explains a network failure and keeps the form', async () => {
    vi.spyOn(api.auth, 'requestReset').mockRejectedValue(new TypeError('Failed to fetch'))
    renderForgot()
    await ask()

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i)
    expect(screen.getByRole('button', { name: /email me a link/i })).toBeInTheDocument()
  })

  it('tells an examiner why no link is coming', async () => {
    // The only failure this endpoint says out loud. Everything else it
    // distinguishes -- unknown, disabled, throttled -- gets the same 202,
    // so that asking here cannot be used to find out who has an account.
    //
    // An examiner is told because the alternative is worse than the leak:
    // "check your email" sends them to an inbox that stays empty, and they
    // come back tomorrow and do it again.
    vi.spyOn(api.auth, 'requestReset').mockRejectedValue(anApiError('examiner_account', 403))
    renderForgot()
    await ask()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/desktop app/i)
    expect(alert).toHaveTextContent(/administrator/i)
    expect(screen.queryByText('Check your email')).toBeNull()
  })

  it('offers a way back to sign in', async () => {
    requestAccepted()
    renderForgot()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('link', { name: /back to sign in/i }))

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
  })
})
