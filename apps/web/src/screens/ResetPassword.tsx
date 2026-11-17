import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { api, errorCode, errorMessage } from '../api/client'
import { Logo } from '../components/Logo'
import { z } from '../zod'

/**
 * MIN_PASSWORD_LENGTH in the API's settings, whose default this is. The
 * server is the authority; this only saves a round trip to be told so.
 */
const MIN_LENGTH = 12

const schema = z
  .object({
    new_password: z.string().min(MIN_LENGTH, `Use at least ${MIN_LENGTH} characters.`),
    confirm: z.string().min(1, 'Type the new password again.'),
  })
  .refine((fields) => fields.new_password === fields.confirm, {
    message: 'The two passwords do not match.',
    path: ['confirm'],
  })

type Fields = z.infer<typeof schema>

/**
 * The other end of the emailed link: `{portal}/reset?token=...`.
 *
 * The path is not free to change. services/auth.py builds that URL from
 * `portal_base_url` and sends it to people, and a link already sitting in an
 * inbox cannot be updated. Renaming this route breaks every reset email that
 * has been sent and not yet used.
 *
 * Outside RequireAuth, like /change-password. Whoever follows this link has
 * forgotten their password, so by definition they cannot be signed in --
 * and a guard that sent them to /sign-in would make the link useless, which
 * is what the route's absence did until now.
 *
 * No session is issued on success, on purpose: reading the mailbox is not
 * the same as being the account holder, and confirm_password_reset revokes
 * every existing session besides. So this ends at the sign-in screen, and
 * saying so beforehand is kinder than a redirect that looks like a failure.
 */
export function ResetPassword() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [failure, setFailure] = useState<string | null>(null)
  const [dead, setDead] = useState(false)

  const token = params.get('token')?.trim() ?? ''

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    defaultValues: { new_password: '', confirm: '' },
  })

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      await api.auth.confirmReset({ requestBody: { token, new_password: fields.new_password } })
      toast.success('Password changed. Sign in with it.')
      void navigate('/sign-in', { replace: true })
    } catch (error) {
      // A spent or expired token is not something retyping the password
      // fixes, so the form goes away rather than inviting a second attempt
      // that cannot succeed.
      if (errorCode(error) === 'invalid_token') setDead(true)
      else setFailure(resetFailure(error))
    }
  })

  // A link that arrived mangled -- wrapped by a mail client, copied by hand,
  // truncated. Nothing to submit, so nothing is offered.
  if (!token || dead) {
    return (
      <main className="es-narrow">
        <div className="es-narrow__card">
          <Logo />
          <h1 className="es-narrow__title">That link no longer works</h1>
          <p className="es-narrow__lede">
            {token
              ? 'This link has expired or has already been used. Each one works once, and only for a short while.'
              : 'This link is incomplete. Mail programs sometimes break long links across lines — try opening it again from the email, or ask for a new one.'}
          </p>
          <div className="es-narrow__actions">
            <Link className="es-linkBtn" to="/forgot-password">
              Send me a new link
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
        <h1 className="es-narrow__title">Choose a new password</h1>
        <p className="es-narrow__lede">
          You will be signed out everywhere else, then asked to sign in with the new password.
        </p>

        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          {failure && (
            <p className="es-signin__failure" role="alert">
              {failure}
            </p>
          )}

          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
            autoFocus
            hint={`At least ${MIN_LENGTH} characters.`}
            error={errors.new_password?.message}
            {...register('new_password')}
          />

          <Input
            label="New password again"
            type="password"
            autoComplete="new-password"
            error={errors.confirm?.message}
            {...register('confirm')}
          />

          <div className="es-narrow__actions">
            <Button type="submit" variant="primary" size="lg" loading={isSubmitting}>
              Save password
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

function resetFailure(error: unknown): string {
  switch (errorCode(error)) {
    case 'weak_password':
      // The API's own sentence names the length it wants, so it beats
      // anything written here that could drift from the setting.
      return errorMessage(error, `Choose a password of at least ${MIN_LENGTH} characters.`)
    case 'rate_limited':
      return 'Too many attempts. Wait a minute, then try again.'
    default:
      return errorMessage(error, 'Could not set the password. Try again.')
  }
}
