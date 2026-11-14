import { app } from 'electron'

/**
 * Injected by electron.vite.config.ts from EXAMINER_PORTAL_URL at build time.
 * Empty when the build did not set one.
 */
declare const __BAKED_PORTAL_URL__: string

/**
 * Where the portal lives.
 *
 * Three sources, in order. The environment variable wins in every build,
 * which is how a pilot machine gets pointed somewhere else without a new
 * installer. A packaged app then falls back to the address baked in at
 * package time, because it is installed on a machine nobody configures and
 * there is nowhere else for one to come from. A development build falls back
 * to the local stand-in.
 *
 * A packaged build with nothing baked in returns an empty string, and every
 * call fails with NotConfiguredError and a message that says so. That is
 * deliberate and worth keeping: a plausible-looking placeholder would fail as
 * a connection error instead, and somebody would spend an afternoon on their
 * wifi.
 */

/** scripts/fake-portal.mjs, the stand-in until PT-041 exists. */
const DEV_DEFAULT = 'http://127.0.0.1:8787'

export function portalBaseUrl(): string {
  const configured = process.env.EXAMINER_PORTAL_URL?.trim()
  if (configured) return configured
  if (!app.isPackaged) return DEV_DEFAULT

  // typeof, not a bare read: the constant only exists once Vite has replaced
  // it, and the unit tests import this module outside that build.
  return typeof __BAKED_PORTAL_URL__ === 'string' ? __BAKED_PORTAL_URL__ : ''
}
