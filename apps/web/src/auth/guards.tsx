import type { ReactNode } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'

import { useSession } from './session'
import { ROLE_LABELS, type Role } from './roles'

/**
 * Nothing renders until the session is known.
 *
 * Deliberately blank rather than a spinner: the check is one request against
 * a warm cookie, and a spinner that appears and vanishes inside 100 ms reads
 * as a flicker, not as progress.
 */
function Settling() {
  return <div className="es-boot" aria-busy="true" aria-live="polite" />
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
 * Read `roles.ts` before relying on this: every signed-in user currently
 * resolves to `admin`, so this allows everything until `SH-014` lands. The
 * mechanism is here so that adding the real grant is a one-line change
 * rather than an audit of every route.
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
