import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate } from 'react-router'

import { api, errorCode, errorMessage } from '../api/client'
import { useSession } from '../auth/session'
import { Logo } from '../components/Logo'
import { z } from '../zod'

const schema = z.object({
  email: z.email('Enter the email address you were given.'),
  password: z.string().min(1, 'Enter your password.'),
})

type Fields = z.infer<typeof schema>

/**
 * DESIGN.md 3.1 also specifies a "Remember this trusted workstation"
 * checkbox. It is not here, because nothing could be behind it: `LoginIn`
 * takes an email and a password and nothing else, and the session length is
 * fixed by the server at 12 h idle / 7 d absolute (SH-013). A checkbox that
 * silently does nothing is worse than an absent one — people tick it, and
 * then wonder why they are signed out anyway. It belongs with the device
 * records in PT-041, which is where "trusted" would acquire a meaning.
 */

/** DESIGN.md 3.1. The three tiles are the product's claim, in its own words. */
const STATS = [
  { figure: '20,000', caption: 'sheets in one night' },
  { figure: 'Top 20', caption: 'checked by a person' },
  { figure: '100%', caption: 'audited' },
]

export function SignIn() {
  const { signedIn } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [failure, setFailure] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  })

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      const response = await api.auth.login({ requestBody: fields })
      signedIn(response.data.user)
      const from = (location.state as { from?: string } | null)?.from
      // A deep link is only worth honouring if the password is not about to
      // be changed; the change screen sends them on afterwards.
      const to = response.data.user.must_change_password ? '/change-password' : (from ?? '/modules')
      void navigate(to, { replace: true })
    } catch (error) {
      setFailure(signInFailure(error))
    }
  })

  return (
    <main className="es-signin">
      <section className="es-signin__form">
        <div className="es-signin__formInner">
          <Logo />
          <p className="es-signin__tag">Handwriting &amp; Drawing Evaluation Platform</p>
          <h1 className="es-signin__title">Sign in to your portal</h1>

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

            <Input
              label="Password"
              type="password"
              autoComplete="current-password"
              error={errors.password?.message}
              {...register('password')}
            />

            <p className="es-signin__forgot">
              <Link className="es-linkBtn" to="/forgot-password">
                Forgot your password?
              </Link>
            </p>

            <Button type="submit" variant="primary" size="lg" block loading={isSubmitting}>
              Sign in
            </Button>
          </form>
        </div>
      </section>

      <aside className="es-signin__pitch" aria-hidden="true">
        <p className="es-signin__eyebrow">ExtraSchool — Identifying Wizards</p>
        <p className="es-signin__headline">Handwriting and drawing evaluation, at state scale.</p>
        <ul className="es-signin__stats">
          {STATS.map((stat) => (
            <li key={stat.caption}>
              <span className="es-signin__figure">{stat.figure}</span>
              <span className="es-signin__caption">{stat.caption}</span>
            </li>
          ))}
        </ul>
      </aside>
    </main>
  )
}

/**
 * One message per failure the server distinguishes.
 *
 * The codes exist precisely so the portal can say something different for
 * each (api/errors.py). A disabled account and a wrong password both being
 * "Could not sign in" is what makes people retype a correct password five
 * times and then telephone somebody.
 */
function signInFailure(error: unknown): string {
  switch (errorCode(error)) {
    case 'invalid_credentials':
      return 'That email address and password do not match. Check both and try again.'
    case 'account_disabled':
      return 'This account has been disabled. Ask an administrator to enable it.'
    // Not a mistake they can correct by retyping. The account is real and
    // works -- in the desktop app, which is the one thing the old
    // "details do not match" wording ruled out.
    case 'examiner_account':
      return (
        'This is an examiner account, for the Spell Bee desktop app, and cannot sign in ' +
        'here. Ask an administrator if you need access to the portal.'
      )
    case 'rate_limited':
      return 'Too many attempts. Wait a minute, then try again.'
    default:
      return errorMessage(error, 'Could not sign in. Try again.')
  }
}
