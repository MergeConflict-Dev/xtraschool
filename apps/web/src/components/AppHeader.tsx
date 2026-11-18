import { Button, initials, type Theme, useTheme } from '@extraschool/ui'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { useCurrentSession, useSession } from '../auth/session'
import { ROLE_LABELS } from '../auth/roles'
import { Logo } from './Logo'

export interface Crumb {
  label: string
  to?: string
}

/**
 * DESIGN.md 2.4: logo, breadcrumb, ⌘K search, theme toggle, bell,
 * name/role/avatar.
 *
 * The search and the bell are placeholders with nothing behind them yet, and
 * they say so when pressed rather than doing nothing. A control that eats a
 * click is read as a broken control; one that explains itself is read as one
 * that has not arrived.
 */
export function AppHeader({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <header className="es-header">
      <Link to="/modules" className="es-header__home" aria-label="ExtraSchool — Modules">
        <Logo size="header" />
      </Link>

      <nav aria-label="Breadcrumb" className="es-header__crumbs">
        <ol>
          {crumbs.map((crumb, index) => {
            const last = index === crumbs.length - 1
            return (
              <li key={crumb.label}>
                {crumb.to && !last ? (
                  <Link to={crumb.to}>{crumb.label}</Link>
                ) : (
                  <span aria-current={last ? 'page' : undefined}>{crumb.label}</span>
                )}
              </li>
            )
          })}
        </ol>
      </nav>

      <div className="es-header__tools">
        <SearchSlot />
        <ThemeToggle />
        <Bell />
        <AccountMenu />
      </div>
    </header>
  )
}

/**
 * The ⌘K slot. Global search is PT-045; this is the affordance, keyboard
 * shortcut included, so the shape of the header is right and the shortcut is
 * not claimed by something else later.
 */
function SearchSlot() {
  const [note, setNote] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setNote(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(false), 2400)
    return () => window.clearTimeout(timer)
  }, [note])

  return (
    <div className="es-header__search">
      <button type="button" className="es-search" onClick={() => setNote(true)}>
        <span className="es-search__label">Search</span>
        <kbd className="es-kbd">⌘K</kbd>
      </button>
      {note && (
        <span className="es-header__note" role="status">
          Search arrives with the evaluations module.
        </span>
      )}
    </div>
  )
}

const THEME_LABEL: Record<Theme, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
}

const NEXT_THEME: Record<Theme, Theme> = {
  light: 'dark',
  dark: 'system',
  system: 'light',
}

/**
 * DESIGN.md 2.1: "a header toggle switches and remembers the choice".
 *
 * Three states, not two. `system` is the one people actually want on a
 * laptop that flips at sunset, and a two-way toggle makes it unreachable
 * once anybody touches it.
 */
function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const next = NEXT_THEME[theme]

  return (
    <button
      type="button"
      className="es-icon-btn"
      onClick={() => setTheme(next)}
      aria-label={`Theme: ${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[next]}.`}
      title={`Theme: ${THEME_LABEL[theme]}`}
    >
      <span aria-hidden="true">{theme === 'dark' ? '◑' : theme === 'light' ? '○' : '◐'}</span>
    </button>
  )
}

function Bell() {
  const [note, setNote] = useState(false)

  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(false), 2400)
    return () => window.clearTimeout(timer)
  }, [note])

  return (
    <div className="es-header__bellWrap">
      <button
        type="button"
        className="es-icon-btn"
        onClick={() => setNote(true)}
        aria-label="Notifications"
      >
        <span aria-hidden="true">🔔</span>
      </button>
      {note && (
        <span className="es-header__note" role="status">
          Nothing to report yet.
        </span>
      )}
    </div>
  )
}

function AccountMenu() {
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
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="es-account" ref={wrap}>
      <button
        type="button"
        className="es-account__button"
        onClick={() => setOpen((it) => !it)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <span className="es-avatar" aria-hidden="true">
          {initials(user.name)}
        </span>
        <span className="es-account__who">
          <span className="es-account__name">{user.name}</span>
          <span className="es-account__role">{ROLE_LABELS[role]}</span>
        </span>
      </button>

      {open && (
        <div className="es-account__menu" role="menu">
          <p className="es-account__email">{user.email}</p>
          {/* Only an administrator can open it, and the route sends anyone
              else back to Modules -- a link that bounces you is worse than
              no link. */}
          {role === 'admin' && (
            <Link to="/admin/users" role="menuitem" onClick={() => setOpen(false)}>
              Users and privileges
            </Link>
          )}
          <Link to="/change-password" role="menuitem" onClick={() => setOpen(false)}>
            Change password
          </Link>
          <Button variant="ghost" role="menuitem" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      )}
    </div>
  )
}

// Re-exported: it moved into the design system when the examiner grew the
// same avatar, and this keeps every existing importer working.
export { initials }
