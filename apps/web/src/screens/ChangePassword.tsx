import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router'

import { api, errorCode, errorMessage } from '../api/client'
import { useSession } from '../auth/session'
import { Logo } from '../components/Logo'
import { z } from '../zod'

/**
 * MIN_PASSWORD_LENGTH in the API's settings, whose default this is. The
 * server is the authority; this only saves a round trip to be told so.
 */
const MIN_LENGTH = 12

const schema = z
  .object({
    current_password: z.string().min(1, 'Enter the password you signed in with.'),
    new_password: z.string().min(MIN_LENGTH, `Use at least ${MIN_LENGTH} characters.`),
    confirm: z.string().min(1, 'Type the new password again.'),
  })
  .refine((fields) => fields.new_password === fields.confirm, {
    message: 'The two new passwords do not match.',
    path: ['confirm'],
  })
  .refine((fields) => fields.new_password !== fields.current_password, {
    message: 'Choose a password you have not used here before.',
    path: ['new_password'],
  })

type Fields = z.infer<typeof schema>

/**
 * The first thing a new account does (SH-013).
 *
 * Not skippable, because the API refuses every other endpoint with
 * `password_change_required` until it is done. Letting the portal render
 * anything else would be a tour of failing requests.
 */
export function ChangePassword() {
  const { state, refresh, signOut } = useSession()
  const navigate = useNavigate()
  const [failure, setFailure] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    defaultValues: { current_password: '', new_password: '', confirm: '' },
  })

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      await api.auth.changePassword({
        requestBody: {
          current_password: fields.current_password,
          new_password: fields.new_password,
        },
      })
      // The server rotates the session and the CSRF token here, so the
      // portal re-reads who it is talking to rather than keeping the user
      // object it had before.
      await refresh()
      toast.success('Password changed.')
      void navigate('/modules', { replace: true })
    } catch (error) {
      setFailure(changeFailure(error))
    }
  })

  const first = state.status === 'signed-in' && state.session.user.must_change_password

  return (
    <main className="es-narrow">
      <div className="es-narrow__card">
        <Logo />
        <h1 className="es-narrow__title">{first ? 'Choose a password' : 'Change your password'}</h1>
        <p className="es-narrow__lede">
          {first
            ? 'This account was created for you with a temporary password. Choose your own before you go on.'
            : 'You will stay signed in on this device.'}
        </p>

        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          {failure && (
            <p className="es-signin__failure" role="alert">
              {failure}
            </p>
          )}

          <Input
            label={first ? 'Temporary password' : 'Current password'}
            type="password"
            autoComplete="current-password"
            autoFocus
            error={errors.current_password?.message}
            {...register('current_password')}
          />

          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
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
            <Button type="button" variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        </form>
      </div>
    </main>
  )
}

function changeFailure(error: unknown): string {
  switch (errorCode(error)) {
    case 'invalid_credentials':
      return 'That is not the password you signed in with.'
    case 'validation_failed':
    case 'unprocessable':
      return errorMessage(error, 'That password cannot be used. Try a longer one.')
    case 'rate_limited':
      return 'Too many attempts. Wait a minute, then try again.'
    default:
      return errorMessage(error, 'Could not change the password. Try again.')
  }
}
