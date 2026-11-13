import { useEffect, useState, type FormEvent } from 'react'

import { BeeIllustration, Button, Input, toast } from '@extraschool/ui'

import logoUrl from '../../../../../assets/logo-wordmark.png'
import type { AuthError, AuthState, Device, SignedOutReason } from '../../shared/auth'
import { OtpInput } from '../components/OtpInput'

/**
 * Email address, then the six-digit code (DESIGN.md 4.1).
 *
 * Everything on this screen is transient and lives here. The session itself
 * is the main process's business: this screen hands over an address and a
 * code and is told what happened, and never sees a token.
 */

/**
 * Seconds left, computed from a deadline rather than counted down.
 *
 * A laptop shut mid-sign-in wakes with a counter that stopped where it was,
 * telling the examiner to wait forty seconds that have already passed.
 * Reading the clock cannot drift that way.
 *
 * The state here is a tick, not the number: the effect's only job is to
 * subscribe to the clock, and the value is derived during render, so it is
 * never a render behind the deadline it was computed from.
 */
function useSecondsUntil(deadline: number | null): number {
  const [, tick] = useState(0)

  useEffect(() => {
    if (deadline === null) return

    const id = setInterval(() => {
      tick((n) => n + 1)
      // One tick past the deadline renders the zero, and then there is
      // nothing left to count -- an interval that keeps firing would
      // re-render this screen every second for as long as it is open.
      if (Date.now() >= deadline) clearInterval(id)
    }, 1000)

    return () => {
      clearInterval(id)
    }
  }, [deadline])

  return secondsUntil(deadline)
}

function secondsUntil(deadline: number | null): number {
  if (deadline === null) return 0
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
}

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

/** Why the examiner is looking at this screen rather than the word list. */
const RETURNING: Partial<Record<SignedOutReason, string>> = {
  revoked: 'You were signed out. Sign in again to carry on.',
  unreadable:
    'The saved sign-in on this computer could not be read, which happens when a Windows profile is restored from another machine. Sign in again.',
  'no-secure-storage':
    'Windows will not give this app a key to encrypt your sign-in with, so it cannot keep you signed in. Ask your organiser for help with this computer.',
}

export interface SignInProps {
  device: Device
  reason: SignedOutReason
  onSignedIn: (state: AuthState) => void
}

export function SignIn({ device, reason, onSignedIn }: SignInProps) {
  const [stage, setStage] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AuthError | null>(null)
  const [resendDeadline, setResendDeadline] = useState<number | null>(null)
  const [expiryDeadline, setExpiryDeadline] = useState<number | null>(null)
  /** Bumping this remounts the boxes: cleared, caret back in the first one. */
  const [attempt, setAttempt] = useState(0)
  /** The current code is dead. Verifying again cannot help; resending can. */
  const [spent, setSpent] = useState(false)

  const resendIn = useSecondsUntil(resendDeadline)
  const expiresIn = useSecondsUntil(expiryDeadline)
  const returning = RETURNING[reason]

  const sendCode = async (resending: boolean) => {
    setBusy(true)
    setError(null)

    const result = await window.examiner.requestCode(email)
    setBusy(false)

    if (!result.ok) {
      setError(result.error)
      // A 429 carries the portal's own countdown. Trusting ours over theirs
      // would offer a Resend button that cannot work yet.
      if (result.error.retryAfterSeconds !== undefined) {
        setResendDeadline(Date.now() + result.error.retryAfterSeconds * 1000)
      }
      return
    }

    setStage('code')
    setSpent(false)
    setCode('')
    setAttempt((n) => n + 1)
    setResendDeadline(Date.now() + result.value.resendInSeconds * 1000)
    setExpiryDeadline(Date.now() + result.value.expiresInSeconds * 1000)
    if (resending) toast('A new code is on its way.')
  }

  const verify = async (entered: string) => {
    setBusy(true)
    setError(null)

    const result = await window.examiner.verifyCode(email, entered)
    setBusy(false)

    if (result.ok) {
      onSignedIn(result.value)
      return
    }

    setError(result.error)
    // Clear the boxes whatever went wrong. Leaving six wrong digits in place
    // means the examiner has to delete them before they can try again.
    setCode('')
    setAttempt((n) => n + 1)

    if (result.error.code === 'too_many_attempts' || result.error.code === 'code_expired') {
      setSpent(true)
      if (result.error.retryAfterSeconds !== undefined) {
        setResendDeadline(Date.now() + result.error.retryAfterSeconds * 1000)
      }
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (stage === 'email') void sendCode(false)
    else if (!spent && code.length === 6) void verify(code)
  }

  return (
    <div className="signin">
      <div className="signin__form">
        <form onSubmit={onSubmit} noValidate>
          <div className="signin__brand">
            {/* The same lockup as the top bar. This block had an empty mark
                and the name as text, so the first screen anybody sees showed
                neither the bee nor the wordmark. */}
            <span className="shell__mark">
              <BeeIllustration size={30} />
            </span>
            <div>
              <img
                className="shell__logo"
                src={logoUrl}
                alt="ExtraSchool"
                width={520}
                height={95}
              />
              <span>Spell Bee · Examiner app</span>
            </div>
          </div>

          {returning ? (
            <p className="signin__notice" role="status">
              {returning}
            </p>
          ) : null}

          {stage === 'email' ? (
            <>
              <div>
                <h1>Sign in to run a session</h1>
                <p className="signin__lede">
                  We will email you a six-digit code. If this is your first time, entering your
                  address is all it takes — the code sets up your account.
                </p>
              </div>

              <Input
                label="Email address"
                type="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value)
                }}
                placeholder="you@school.in"
                autoComplete="email"
                autoFocus
                disabled={busy}
                {...(error ? { error: error.message } : {})}
              />

              <Button type="submit" variant="primary" size="lg" block loading={busy}>
                Email me a code
              </Button>
            </>
          ) : (
            <>
              <div>
                <h1>Enter the code</h1>
                <p className="signin__lede">
                  If <strong>{email}</strong> has an examiner account, a six-digit code is on its
                  way. It is good for five minutes.
                </p>
              </div>

              <OtpInput
                key={attempt}
                label="Six-digit code"
                onChange={setCode}
                onComplete={(entered) => {
                  // Submitting the moment the sixth digit lands is the whole
                  // point of six boxes; a Verify button they must then find
                  // makes the boxes slower than one field.
                  if (!spent) void verify(entered)
                }}
                disabled={busy || spent}
                invalid={error !== null}
                describedBy="signin-code-status"
              />

              <p className="signin__status" id="signin-code-status" role="status">
                {error ? (
                  <span className="signin__error">{error.message}</span>
                ) : expiresIn > 0 ? (
                  `This code expires in ${clock(expiresIn)}.`
                ) : (
                  'This code has expired. Send a new one.'
                )}
              </p>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                block
                loading={busy}
                disabled={spent || code.length !== 6}
              >
                Verify and continue
              </Button>

              <div className="signin__row">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || resendIn > 0}
                  onClick={() => void sendCode(true)}
                >
                  {resendIn > 0 ? `Resend in ${resendIn}s` : 'Send a new code'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setStage('email')
                    setError(null)
                    setCode('')
                    setSpent(false)
                  }}
                >
                  Change email
                </Button>
              </div>
            </>
          )}

          <p className="signin__foot">
            Signing in on <strong>{device.name}</strong>. Your organiser can see this computer in
            the portal and sign it out. The word list is kept here, so a session runs even if the
            connection drops.
          </p>
        </form>
      </div>

      <aside className="signin__hero">
        <div className="signin__serif">ExtraSchool — Identifying Wizards</div>
        <h2>
          Run the Spell Bee <em>from one screen.</em>
        </h2>
        <p>
          Pull the word list from the portal, pick the level and scope, and share the student stage
          on your Teams or Zoom call. You see the word and its meaning; the student only hears it.
        </p>
        <div className="signin__pills">
          <span>Level 1 · audio only</span>
          <span>Level 2 · audio + meaning</span>
          <span>No repeats · random sets</span>
        </div>
      </aside>
    </div>
  )
}
