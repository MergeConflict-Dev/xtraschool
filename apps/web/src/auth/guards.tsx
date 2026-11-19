import { type ReactNode, useEffect, useState } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'

import { useSession } from './session'
import { ROLE_LABELS, type Role } from './roles'

/**
 * What shows while the session is being checked.
 *
 * Nothing for the first half second: the check is one request against a
 * warm cookie, and a spinner that appears and vanishes inside 100 ms reads
 * as a flicker, not as progress.
 *
 * But the API scales to zero, and the first request after a quiet spell
 * waits for a server to start -- measured at eight seconds on staging. A
 * blank page for that long reads as a broken site, which is how this was
 * found. So after the half second it says it is loading, and after a few
 * more it says why.
 */
const SETTLING_QUIET_MS = 500
const SETTLING_SLOW_MS = 4000

export function Settling() {
  const [stage, setStage] = useState<'quiet' | 'loading' | 'slow'>('quiet')

  useEffect(() => {
    const loading = setTimeout(() => setStage('loading'), SETTLING_QUIET_MS)
    const slow = setTimeout(() => setStage('slow'), SETTLING_SLOW_MS)
    return () => {
      clearTimeout(loading)
      clearTimeout(slow)
    }
  }, [])

  return (
    <div className="es-boot" aria-busy="true" aria-live="polite">
      {stage !== 'quiet' && (
        <div className="es-boot__message">
          <span className="es-boot__dot" aria-hidden="true" />
          <p>Loading ExtraSchool…</p>
          {stage === 'slow' && (
            <p className="es-boot__why">
              The server is waking up after a quiet spell. This takes a few seconds.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Signed in, or sent to sign in.
 *
 * The attempted path is carried in router state so sign-in can return the
 * person to where they were going. Someone who follows a link to a deep page
 * after their session expires should not land on Modules and have to find
 * their way back.
 */
export function RequireAuth() {
  const { state } = useSession()
  const location = useLocation()

  if (state.status === 'loading') return <Settling />
  if (state.status === 'signed-out') {
    return <Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />
  }

  // SH-013 issues accounts whose first act must be to choose a password. The
  // API refuses everything else with password_change_required, so letting
  // the portal render the rest would be a tour of failing requests.
  if (state.session.user.must_change_password) {
    return <Navigate to="/change-password" replace />
  }

  return <Outlet />
}

/**
 * A role check on a route.
 *
 * Read `roles.ts` before relying on this. SH-014 made it real: `/auth/me`
 * returns the roles a user holds globally, and `roleOf` resolves the most
 * capable of them. Until it landed every user resolved to `admin` and this
 * allowed everything.
 *
 * It is a redirect, not a 403 page. Someone who cannot open a page did not
 * ask to see an error — they followed a link that was not for them — and
 * Modules is the one page everybody can reach.
 */
export function RequireRole({ allow, children }: { allow: readonly Role[]; children?: ReactNode }) {
  const { state } = useSession()

  if (state.status === 'loading') return <Settling />
  if (state.status === 'signed-out') return <Navigate to="/sign-in" replace />

  if (!allow.includes(state.session.role)) {
    return <Navigate to="/modules" replace state={{ deniedTo: allow.map(label).join(' or ') }} />
  }

  return <>{children ?? <Outlet />}</>
}

function label(role: Role): string {
  return ROLE_LABELS[role]
}

/** The sign-in screen, for people who are already signed in. */
export function RedirectIfSignedIn({ children }: { children: ReactNode }) {
  const { state } = useSession()

  if (state.status === 'loading') return <Settling />
  if (state.status === 'signed-in') {
    const to = state.session.user.must_change_password ? '/change-password' : '/modules'
    return <Navigate to={to} replace />
  }

  return <>{children}</>
}
