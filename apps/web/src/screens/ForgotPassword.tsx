import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'

import { api, errorCode, errorMessage } from '../api/client'
import { Logo } from '../components/Logo'
import { z } from '../zod'

/**
 * password_reset_ttl_seconds in the API's settings, whose default this is.
 * Said here as well as in the email because somebody who comes back to a
 * tab an hour later should know why the link stopped working.
 */
const LINK_MINUTES = 30

const schema = z.object({
  email: z.email('Enter the email address you sign in with.'),
})

type Fields = z.infer<typeof schema>

/**
 * Asks the API to email a reset link.
 *
 * The second state is the point of the screen. `/auth/reset/request` answers
 * 202 for an unknown address, a disabled account and a throttled one exactly
 * as it does for a real send (services/auth.py says so at length), and this
 * screen has to keep that promise. "We have emailed you a link" is false in
 * three of those four cases, and worse, it is an oracle: type an address,
 * read the answer, learn whether that person has an account here. So the
 * confirmation is conditional, and it is conditional on purpose.
 *
 * The address is echoed back because the commonest reason a link never
 * arrives is a typo, and it is the one thing this screen can help with
 * without telling anybody anything.
 */
export function ForgotPassword() {
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    defaultValues: { email: '' },
  })

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      await api.auth.requestReset({ requestBody: { email: fields.email } })
      setSentTo(fields.email)
    } catch (error) {
      // Almost everything the endpoint distinguishes, it answers 202 to --
      // an unknown address, a disabled account, a throttled one. The
      // exception is an examiner account, which is refused out loud: a
      // reset link is no use to an account with no password, and the 202
      // would send somebody to an inbox that stays empty.
      if (errorCode(error) === 'examiner_account') {
        setFailure(
          'This is an examiner account, for the Spell Bee desktop app. It has no portal ' +
            'password to reset. Ask an administrator if you need access to the portal.',
        )
        return
      }
      setFailure(errorMessage(error, 'Could not send the link. Try again.'))
    }
  })

  if (sentTo) {
    return (
      <main className="es-narrow">
        <div className="es-narrow__card">
          <Logo />
          <h1 className="es-narrow__title">Check your email</h1>
          <p className="es-narrow__lede">
            If <strong>{sentTo}</strong> has an account here, a link to choose a new password is on
            its way. It works once, and only for the next {LINK_MINUTES} minutes.
          </p>
          <p className="es-narrow__lede">
            Nothing arrived? Check the spam folder, then make sure that is the address the account
            was set up with.
          </p>
          <div className="es-narrow__actions">
            <Link className="es-linkBtn" to="/sign-in">
              Back to sign in
            </Link>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className="es-narrow">
      <div className="es-narrow__card">
        <Logo />
        <h1 className="es-narrow__title">Forgot your password?</h1>
        <p className="es-narrow__lede">
          Type the address you sign in with and we will email you a link to choose a new password.
        </p>

        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          {failure && (
            <p className="es-signin__failure" role="alert">
              {failure}
            </p>
          )}

          <Input
            label="Email"
            type="email"
            autoComplete="username"
            autoFocus
            placeholder="you@school.example"
            error={errors.email?.message}
            {...register('email')}
          />

          <div className="es-narrow__actions">
            <Button type="submit" variant="primary" size="lg" loading={isSubmitting}>
              Email me a link
            </Button>
            <Link className="es-linkBtn" to="/sign-in">
              Back to sign in
            </Link>
          </div>
        </form>
      </div>
    </main>
  )
}
