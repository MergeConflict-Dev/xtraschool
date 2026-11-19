import { Outlet, useLocation } from 'react-router'

import { AppHeader, type Crumb } from './AppHeader'

/**
 * Header plus the routed page.
 *
 * The breadcrumb is derived from the path rather than passed down by each
 * screen. DESIGN.md 2.4 wants "Modules › Evaluation › name · status", which
 * is exactly the URL — so a screen that forgets to declare its crumb cannot
 * happen, and the crumb cannot disagree with the address bar.
 */
export function Shell() {
  const { pathname } = useLocation()

  return (
    <div className="es-shell">
      <AppHeader crumbs={crumbsFor(pathname)} />
      <main className="es-shell__main">
        <Outlet />
      </main>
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
  barcodes: 'QR labels',
  entries: 'Scanned sheets',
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
