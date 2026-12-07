import { initials } from '@extraschool/ui'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router'

import { ROLE_LABELS } from '../auth/roles'
import { useCurrentSession, useSession } from '../auth/session'
import { Logo } from './Logo'

/**
 * The left panel: where you can go, and who you are.
 *
 * After the client's sample: the modules, the users screen for an
 * administrator, and the account with its sign-out at the foot. It folds
 * to a rail of icons on a wide screen and slides in over the page on a
 * narrow one; Shell decides which, this only draws it.
 */
export function Sidebar({
  collapsed,
  overlay,
  open,
  onClose,
}: {
  /** A rail of icons rather than the full panel. Wide screens only. */
  collapsed: boolean
  /** Narrow screens: the panel floats over the page instead of beside it. */
  overlay: boolean
  /** Overlay only: whether it is showing. */
  open: boolean
  onClose: () => void
}) {
  const { role } = useCurrentSession()
  const rail = collapsed && !overlay

  // Escape closes the overlay, as it closes every other thing that floats.
  useEffect(() => {
    if (!overlay || !open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [overlay, open, onClose])

  // Choosing a page closes the overlay; on a wide screen it stays put.
  const navigated = overlay ? onClose : undefined

  return (
    <>
      {overlay && open && (
        <div className="es-sidebar__backdrop" aria-hidden="true" onClick={onClose} />
      )}
      <aside
        id="es-sidebar"
        className="es-sidebar"
        aria-label="Main"
        data-rail={rail || undefined}
        data-overlay={overlay || undefined}
        data-open={(overlay && open) || undefined}
        // Off-screen in overlay mode: out of the tab order too, or a
        // keyboard user tabs into a panel they cannot see.
        inert={overlay && !open ? true : undefined}
      >
        <Link to="/modules" className="es-sidebar__home" onClick={navigated}>
          {rail ? (
            <span className="es-sidebar__mark" aria-label="ExtraSchool — Modules">
              E
            </span>
          ) : (
            <Logo size="header" />
          )}
        </Link>

        <nav className="es-sidebar__nav">
          <p className="es-sidebar__group">Modules</p>
          <Item to="/spell-bee" label="Spell Bee" rail={rail} onClick={navigated}>
            <path d="M8 1.8 13.4 5v6L8 14.2 2.6 11V5z" />
            <path d="M8 5.2v5.6M5.6 6.6 8 8l2.4-1.4" />
          </Item>
          <Item to="/evaluations" label="Evaluations" rail={rail} onClick={navigated}>
            <rect x="3" y="2.5" width="10" height="12" rx="1.6" />
            <path d="M6 2.5V1.5h4v1M5.6 8.4l1.6 1.6 3.2-3.2" />
          </Item>

          {/* Only for the role that can open it: a link that bounces you
              back to Modules is worse than no link. */}
          {role === 'admin' && (
            <>
              <p className="es-sidebar__group">Admin</p>
              <Item to="/admin/users" label="Users and privileges" rail={rail} onClick={navigated}>
                <circle cx="6" cy="5.5" r="2.4" />
                <path d="M1.8 13.5c.4-2.4 2.1-3.7 4.2-3.7s3.8 1.3 4.2 3.7" />
                <path d="M10.6 3.4a2.3 2.3 0 0 1 0 4.4M12 9.9c1.2.5 2 1.6 2.2 3.6" />
              </Item>
              <Item to="/admin/audit" label="Audit log" rail={rail} onClick={navigated}>
                <path d="M4 1.8h6l2.6 2.6v9.8H4z" />
                <path d="M6.2 7h4.2M6.2 9.4h4.2M6.2 11.8h2.6" />
              </Item>
            </>
          )}
        </nav>

        <Account rail={rail} onNavigate={navigated} />
      </aside>
    </>
  )
}

function Item({
  to,
  label,
  rail,
  onClick,
  children,
}: {
  to: string
  label: string
  rail: boolean
  onClick: (() => void) | undefined
  children: ReactNode
}) {
  return (
    <NavLink
      to={to}
      className="es-sidebar__item"
      onClick={onClick}
      // The rail shows no words, so the name has to be somewhere: the
      // tooltip for a mouse, the accessible name for everyone else.
      title={rail ? label : undefined}
      aria-label={rail ? label : undefined}
    >
      <Icon>{children}</Icon>
      {!rail && <span>{label}</span>}
    </NavLink>
  )
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="es-sidebar__icon"
      viewBox="0 0 16 16"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/**
 * Who is signed in, at the foot of the panel, with sign-out beside it.
 *
 * The card opens a small menu upwards with the email and Change password,
 * which used to live in the header's account menu. Sign out is its own
 * button rather than a menu item because the client asked for it there.
 */
function Account({ rail, onNavigate }: { rail: boolean; onNavigate: (() => void) | undefined }) {
  const { user, role } = useCurrentSession()
  const { signOut } = useSession()
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  // Close on an outside click and on Escape. Both, because a menu that only
  // closes on Escape traps a mouse user and one that only closes on a click
  // traps a keyboard user.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div className="es-sidebar__account" ref={wrap} data-rail={rail || undefined}>
      {open && (
        <div className="es-sidebar__menu" role="menu">
          <p className="es-sidebar__email">{user.email}</p>
          <Link
            to="/change-password"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onNavigate?.()
            }}
          >
            Change password
          </Link>
        </div>
      )}

      <button
        type="button"
        className="es-sidebar__who"
        onClick={() => setOpen((it) => !it)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${user.name}, ${ROLE_LABELS[role]}`}
        title={rail ? user.name : undefined}
      >
        <span className="es-avatar" aria-hidden="true">
          {initials(user.name)}
        </span>
        {!rail && (
          <span className="es-sidebar__whoText" aria-hidden="true">
            <span className="es-sidebar__name">{user.name}</span>
            <span className="es-sidebar__role">{ROLE_LABELS[role]}</span>
          </span>
        )}
      </button>

      <button
        type="button"
        className="es-sidebar__signOut"
        onClick={() => void signOut()}
        aria-label="Sign out"
        title="Sign out"
      >
        <Icon>
          <path d="M6.5 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v8.4a1.3 1.3 0 0 0 1.3 1.3h2.7" />
          <path d="M10.5 11 13.5 8l-3-3M13.4 8H6.5" />
        </Icon>
      </button>
    </div>
  )
}
