import { useCallback, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'

import { AppHeader, type Crumb } from './AppHeader'
import { Sidebar } from './Sidebar'

/** Below this the sidebar floats over the page instead of sitting beside it. */
export const WIDE = '(min-width: 900px)'
const KEY = 'es-sidebar'

function useWide(): boolean {
  const query = () => typeof window.matchMedia === 'function' && window.matchMedia(WIDE).matches
  const [wide, setWide] = useState(query)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const list = window.matchMedia(WIDE)
    const onChange = () => setWide(list.matches)
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [])
  return wide
}

/** A per-viewer convenience, so storage that throws or forgets is fine. */
function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'collapsed'
  } catch {
    return false
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(KEY, collapsed ? 'collapsed' : 'open')
  } catch {
    // Private window or blocked storage: it just will not be remembered.
  }
}

/**
 * Sidebar, header, and the routed page.
 *
 * One toggle, two meanings. On a wide screen it folds the sidebar to a rail
 * of icons and back, and that choice is remembered. On a narrow one the
 * sidebar is an overlay, closed by default, opened by the toggle and closed
 * again by choosing a page, the backdrop or Escape.
 *
 * The breadcrumb is derived from the path rather than passed down by each
 * screen. DESIGN.md 2.4 wants "Modules › Evaluation › name · status", which
 * is exactly the URL — so a screen that forgets to declare its crumb cannot
 * happen, and the crumb cannot disagree with the address bar.
 */
export function Shell() {
  const { pathname } = useLocation()
  const wide = useWide()
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [drawer, setDrawer] = useState(false)

  const closeDrawer = useCallback(() => setDrawer(false), [])

  function toggle() {
    if (wide) {
      setCollapsed((it) => {
        writeCollapsed(!it)
        return !it
      })
    } else {
      setDrawer((it) => !it)
    }
  }

  return (
    <div className="es-shell">
      <Sidebar collapsed={collapsed} overlay={!wide} open={drawer} onClose={closeDrawer} />
      <div className="es-shell__body">
        <AppHeader
          crumbs={crumbsFor(pathname)}
          navOpen={wide ? !collapsed : drawer}
          onToggleNav={toggle}
        />
        <main className="es-shell__main">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

const TITLES: Record<string, string> = {
  modules: 'Modules',
  'spell-bee': 'Spell Bee',
  'change-password': 'Password',
  admin: 'Admin',
  users: 'Users and privileges',
  evaluations: 'Evaluation',
  'qr-codes': 'QR codes',
  entries: 'Entries',
  students: 'Students',
  reconcile: 'Reconcile',
  evaluate: 'Evaluate',
  'human-check': 'Human check',
  results: 'Analytical report',
  report: 'Merged report',
  audit: 'Audit',
  setup: 'Setup',
}

export function crumbsFor(pathname: string): Crumb[] {
  const segments = pathname.split('/').filter(Boolean)
  const crumbs: Crumb[] = [{ label: 'Modules', to: '/modules' }]

  // The first segment is already "Modules" when that is where we are, so it
  // is not added twice.
  if (segments[0] === 'modules' || segments.length === 0) return crumbs

  let path = ''
  for (const segment of segments) {
    path += `/${segment}`
    crumbs.push({ label: TITLES[segment] ?? labelFor(segment), to: path })
  }
  return crumbs
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * An id in the path is a contest, and "6bd5aa1c B68b 443d…" is not a crumb.
 *
 * The crumb is derived from the URL and the URL does not carry the name, so
 * this says what the thing is rather than which one. The page's own heading
 * names it, a line below.
 */
function labelFor(segment: string): string {
  return UUID.test(segment) ? 'Contest' : titleCase(segment)
}

function titleCase(segment: string): string {
  const spaced = segment.replace(/-/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
