/**
 * One content security policy, delivered two ways.
 *
 * In development the renderer is served over http by Vite and the policy
 * arrives as a response header from main/security.ts. In production it is
 * loaded with `loadFile` over file://, and **webRequest.onHeadersReceived
 * does not fire for file:// URLs** — so the header protects nothing in the
 * build that actually ships, and the meta tag injected at build time is the
 * only policy in force there.
 *
 * Both come from this file so they cannot drift. Plain strings, no electron
 * import: the Vite config loads this at build time, long before any Electron
 * module exists.
 */

const BASE = [
  "default-src 'none'",
  "script-src 'self'",
  // React writes `style` attributes and CSP counts those as inline styles.
  // A real loosening, confined to styles: an injected stylesheet can deface
  // the stage, which is recoverable; injected script owns the machine.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // Cached pronunciation audio, from disk and from blobs.
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
]

/**
 * Directives the HTML spec ignores in a <meta> element — Chromium logs
 * "directive 'frame-ancestors' is ignored when delivered via a <meta>
 * element" and drops them. They are kept on the header, where they work.
 *
 * In production nothing enforces these, because production has no header.
 * That costs nothing in practice: a file:// window in a desktop app is not
 * reachable by a remote page that could frame it. Worth stating rather than
 * leaving a reader to assume the meta tag covers everything the header does.
 */
const HEADER_ONLY = ["frame-ancestors 'none'"]

/** Injected into index.html by the renderer build. The shipped policy. */
export const META_CSP = BASE.join('; ')

/**
 * For onHeadersReceived. Passing the dev server URL widens it enough for Vite
 * to serve modules and run HMR — it injects inline script and opens a
 * websocket, both of which the shipped policy refuses.
 *
 * A separate argument rather than a boolean flag, so that widening the policy
 * requires having a dev server to point at.
 */
export function headerCsp(devServerUrl?: string): string {
  if (!devServerUrl) return [...BASE, ...HEADER_ONLY].join('; ')

  const origin = new URL(devServerUrl).origin
  const ws = origin.replace(/^http/, 'ws')

  const relaxed = BASE.map((directive) => {
    if (directive.startsWith('default-src')) return `default-src 'self' ${origin}`
    if (directive.startsWith('script-src')) return `script-src 'self' 'unsafe-inline' ${origin}`
    if (directive.startsWith('connect-src')) return `connect-src 'self' ${origin} ${ws}`
    return directive
  })

  return [...relaxed, ...HEADER_ONLY].join('; ')
}
