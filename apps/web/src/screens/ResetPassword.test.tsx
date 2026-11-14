import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { anApiError, renderApp, signedOut } from '../test-utils'
import { ResetPassword } from './ResetPassword'

const GOOD = 'correct horse battery staple'

function renderReset(route = '/reset?token=t0ken') {
  signedOut()
  return renderApp(
    <Routes>
      <Route path="/reset" element={<ResetPassword />} />
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
      <Route path="/forgot-password" element={<p>forgot-password screen</p>} />
    </Routes>,
    { route },
  )
}

function confirmAccepted() {
  return vi.spyOn(api.auth, 'confirmReset').mockResolvedValue({ data: {}, meta: {} })
}

function confirmFailsWith(code: string, status = 400) {
  return vi.spyOn(api.auth, 'confirmReset').mockRejectedValue(anApiError(code, status))
}

async function choose(password = GOOD, again = password) {
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(/^new password$/i), password)
  await user.type(screen.getByLabelText(/new password again/i), again)
  await user.click(screen.getByRole('button', { name: /save password/i }))
  return user
}

describe('ResetPassword', () => {
  it('takes the token from the link', async () => {
    const confirm = confirmAccepted()
    renderReset('/reset?token=abc123')
    await choose()

    expect(confirm).toHaveBeenCalledWith({
      requestBody: { token: 'abc123', new_password: GOOD },
    })
  })

  it('sends them to sign in afterwards, because no session is issued', async () => {
    confirmAccepted()
    renderReset()
    await choose()

    expect(await screen.findByText('sign-in screen')).toBeInTheDocument()
  })

  /**
   * A link that arrived without its token -- wrapped across lines by a mail
   * client, or copied by hand. There is nothing to submit, so the form is
   * not offered at all rather than failing on the round trip.
   */
  it('offers no form when the link carries no token', async () => {
    const confirm = confirmAccepted()
    renderReset('/reset')

    expect(await screen.findByText(/that link no longer works/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/^new password$/i)).toBeNull()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does not call the API when the two passwords differ', async () => {
    const confirm = confirmAccepted()
    renderReset()
    await choose(GOOD, 'something else entirely')

    expect(await screen.findByText(/do not match/i)).toBeInTheDocument()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('does not call the API with a password the server would refuse', async () => {
    const confirm = confirmAccepted()
    renderReset()
    await choose('short')

    // The exact sentence, not a loose match: the field's own hint reads
    // "At least 12 characters." and would satisfy a regex either way,
    // passing whether or not the password was actually refused.
    expect(await screen.findByText('Use at least 12 characters.')).toBeInTheDocument()
    expect(confirm).not.toHaveBeenCalled()
  })

  /**
   * Retyping cannot fix a spent token, so the form goes away. Leaving it up
   * invites a second attempt that is guaranteed to fail the same way.
   */
  it('withdraws the form when the token is spent, and offers a new link', async () => {
    confirmFailsWith('invalid_token')
    renderReset()
    await choose()

    expect(await screen.findByText(/that link no longer works/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save password/i })).toBeNull()

    const user = userEvent.setup()
    await user.click(screen.getByRole('link', { name: /send me a new link/i }))
    expect(await screen.findByText('forgot-password screen')).toBeInTheDocument()
  })

  it('keeps the form when only the password was refused', async () => {
    confirmFailsWith('weak_password', 422)
    renderReset()
    await choose()

    expect(await screen.findByRole('alert')).toHaveTextContent(/weak_password/)
    expect(screen.getByRole('button', { name: /save password/i })).toBeInTheDocument()
  })

  it('explains a network failure rather than blaming the link', async () => {
    vi.spyOn(api.auth, 'confirmReset').mockRejectedValue(new TypeError('Failed to fetch'))
    renderReset()
    await choose()

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i)
    expect(screen.queryByText(/that link no longer works/i)).toBeNull()
  })
})
