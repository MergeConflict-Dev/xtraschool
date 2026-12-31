import { ApiClient, ApiError } from '@extraschool/api-client'

/**
 * The one configured client for the portal.
 *
 * BASE is empty on purpose. The portal is served from the same origin as the
 * API — through Vite's proxy in development, through Firebase Hosting's
 * rewrite in staging and production (ADR 0008) — so every path is relative.
 * An absolute base would also break the session: the cookie is SameSite=Lax
 * and a cross-origin request does not carry it.
 */
export const api = new ApiClient({
  BASE: '',
  WITH_CREDENTIALS: true,
  CREDENTIALS: 'include',
  // A resolver, not a fixed object: the CSRF token is rotated by the server
  // (a new one on sign-in, on password change, on session renewal) and a
  // value captured once would be stale by the next unsafe request.
  HEADERS: () => {
    const csrf = readCsrfCookie()
    return Promise.resolve(csrf ? { 'X-CSRF-Token': csrf } : {})
  },
})

/**
 * Must match CSRF_COOKIE_NAME in the API's settings, whose default this is.
 * When a custom domain lands it becomes `__Host-es_csrf` (api/deps.py).
 */
const CSRF_COOKIE = 'es_csrf'

/** The CSRF cookie is deliberately not httponly so this can read it. */
export function readCsrfCookie(): string | null {
  const match = new RegExp(`(?:^|;\\s*)${CSRF_COOKIE}=([^;]*)`).exec(document.cookie)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

/**
 * Error codes from the API's RFC 7807 bodies (api/errors.py).
 *
 * Only the ones the portal acts on differently. The codes are stable and
 * never reused, so matching on them is safe in a way that matching on a
 * message never is.
 */
export type ApiErrorCode =
  | 'validation_failed'
  | 'not_found'
  | 'conflict'
  | 'unauthenticated'
  | 'forbidden'
  | 'rate_limited'
  | 'payload_too_large'
  | 'unprocessable'
  | 'invalid_credentials'
  | 'session_expired'
  | 'account_disabled'
  | 'password_change_required'
  | 'invalid_token'
  | 'weak_password'
  | 'csrf_failed'
  | 'examiner_account'
  | 'internal_error'

interface ProblemBody {
  code?: string
  detail?: string
  title?: string
}

function problem(error: unknown): ProblemBody | null {
  if (!(error instanceof ApiError)) return null
  const body: unknown = error.body
  return typeof body === 'object' && body !== null ? body : null
}

export function errorCode(error: unknown): ApiErrorCode | null {
  const code = problem(error)?.code
  return typeof code === 'string' ? (code as ApiErrorCode) : null
}

export function isUnauthenticated(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'unauthenticated' || code === 'session_expired'
}

/**
 * What to put in front of the user.
 *
 * The API writes `detail` for people, not for logs, so it is preferred over
 * anything invented here. The fallback matters more than it looks: a network
 * failure produces no body at all, and "Something went wrong" with no next
 * step is the error message people complain about most.
 */
export function errorMessage(error: unknown, fallback: string): string {
  const detail = problem(error)?.detail
  if (typeof detail === 'string' && detail.trim()) return detail
  if (error instanceof ApiError) return fallback
  return 'The portal could not reach the server. Check your connection and try again.'
}
