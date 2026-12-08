import { initials, type Theme, useTheme } from '@extraschool/ui'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { SearchPalette } from '../search/SearchPalette'
import { Logo } from './Logo'

export interface Crumb {
  label: string
  to?: string
}

/**
 * DESIGN.md 2.4: breadcrumb, ⌘K search, theme toggle, bell. The logo and
 * the account moved to the sidebar (the client's sample, 2026-11-20); the
 * logo stays here only on a phone, where the sidebar is hidden.
 *
 * The bell is a placeholder with nothing behind it yet, and it says so when
 * pressed rather than doing nothing. A control that eats a click is read as
 * a broken control; one that explains itself is read as one that has not
 * arrived.
 */
export function AppHeader({
  crumbs,
  navOpen,
  onToggleNav,
}: {
  crumbs: Crumb[]
  /** Whether the sidebar is showing in full, for the toggle's state. */
  navOpen: boolean
  onToggleNav: () => void
}) {
  return (
    <header className="es-header">
      <button
        type="button"
        className="es-icon-btn es-header__navToggle"
        onClick={onToggleNav}
        aria-controls="es-sidebar"
        aria-expanded={navOpen}
        aria-label={navOpen ? 'Close the side panel' : 'Open the side panel'}
        title={navOpen ? 'Close the side panel' : 'Open the side panel'}
      >
        <svg
          viewBox="0 0 16 16"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          aria-hidden="true"
        >
          <rect x="1.8" y="2.5" width="12.4" height="11" rx="2" />
          <path d="M6 2.5v11" />
        </svg>
      </button>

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
      </div>
    </header>
  )
}

/** Where the shortcut is written as ⌘K; everywhere else it is Ctrl K. */
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent)

/**
 * Global search (PT-035). The button, and ⌘K or Ctrl K from anywhere --
 * including from inside a text box, which is the point of a shortcut with a
 * modifier on it.
 */
function SearchSlot() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((was) => !was)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="es-header__search">
      <button
        type="button"
        className="es-search"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-keyshortcuts={MAC ? 'Meta+K' : 'Control+K'}
      >
        <span className="es-search__label">Search</span>
        <kbd className="es-kbd">{MAC ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <SearchPalette open={open} onClose={() => setOpen(false)} />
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

// Re-exported: it moved into the design system when the examiner grew the
// same avatar, and this keeps every existing importer working.
export { initials }
