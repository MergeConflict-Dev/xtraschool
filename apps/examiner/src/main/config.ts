import { app } from 'electron'

/**
 * Where the portal lives.
 *
 * There is no deployed API yet, so a packaged build has no default: it
 * returns an empty string and every call fails with NotConfiguredError and a
 * message that says so. That is deliberate. A plausible-looking placeholder
 * would fail as a connection error instead, and somebody would spend an
 * afternoon on their wifi. EX-013 bakes the real address in at package time.
 *
 * The environment variable stays as an override in every build, which is how
 * a pilot machine gets pointed at staging without a new installer.
 */

/** scripts/fake-portal.mjs, the stand-in until PT-041 exists. */
const DEV_DEFAULT = 'http://127.0.0.1:8787'

export function portalBaseUrl(): string {
  const configured = process.env.EXAMINER_PORTAL_URL?.trim()
  if (configured) return configured
  return app.isPackaged ? '' : DEV_DEFAULT
}
