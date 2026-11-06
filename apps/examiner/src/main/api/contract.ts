/**
 * The examiner auth endpoints, as this client expects them.
 *
 * PT-041 implements the other side. It is Backlog at the time of writing, so
 * this file is the specification rather than a description -- written here
 * because the client had to be built against something, and a contract in a
 * typed file that both sides read beats one in a conversation. The dev
 * stand-in at scripts/fake-portal.mjs implements exactly this, which makes it
 * an executable copy of the same spec.
 *
 * Conventions are the API's existing ones, not new ones:
 *
 *   * Every success is wrapped in `{ data, meta }` (api/envelope.py).
 *   * Every failure is RFC 7807 `application/problem+json` with a stable
 *     machine-readable `code` and a human `detail` (api/errors.py). The
 *     client switches on `code`; the examiner reads `detail`.
 *   * Field names are snake_case, because FastAPI and Pydantic produce them.
 *     The mapping to camelCase happens in client.ts and goes no further.
 *
 * Bearer tokens rather than the portal's session cookie. The portal's
 * `/auth/login` is for a human in a browser, where a cookie plus CSRF is the
 * right shape; this is a desktop app that must survive a week of intermittent
 * network and resume without asking anyone to type anything, which is what
 * refresh-token rotation is for.
 */

/** Separate from `/auth/*` so the two sign-in modes cannot be confused. */
export const AUTH_BASE = '/auth/examiner'

export const Endpoint = {
  requestCode: `${AUTH_BASE}/otp/request`,
  verifyCode: `${AUTH_BASE}/otp/verify`,
  refresh: `${AUTH_BASE}/refresh`,
  signOut: `${AUTH_BASE}/signout`,
  me: `${AUTH_BASE}/me`,
} as const

/**
 * The policy is the portal's, enforced there. These values are mirrored for
 * the UI only -- a countdown has to start from something before the first
 * response arrives. Where a response says otherwise, the response wins.
 */
export const OTP_POLICY = {
  digits: 6,
  /** Minutes the code stays valid. */
  expiryMinutes: 5,
  /** Wrong codes before this one is burned and a new one must be requested. */
  attempts: 3,
  /** Seconds between sends, per address. */
  resendSeconds: 60,
} as const

// --------------------------------------------------------------- the wire

/** POST /auth/examiner/otp/request */
export interface RequestCodeBody {
  email: string
}

/**
 * 202, always.
 *
 * Unknown address, disabled account, already throttled, actually sent: one
 * answer. Any difference -- status, wording, even measurably different
 * latency -- turns this endpoint into a way to ask whether a given person has
 * an examiner account here. They are children's teachers; that is not a
 * question to answer. The portal's password reset is 202 for the same reason
 * and says so at length in routers/auth.py.
 *
 * The cost is paid in the UI: an examiner who mistypes their address gets a
 * code that never arrives rather than "no such account". The sign-in screen
 * is worded to suit that ("if that address has an examiner account").
 */
export interface RequestCodeData {
  expires_in: number
  resend_in: number
}

/** POST /auth/examiner/otp/verify */
export interface VerifyCodeBody {
  email: string
  code: string
  /** Registers or updates the device row. Idempotent on `id`. */
  device: {
    id: string
    name: string
    platform: string
  }
}

export interface ExaminerData {
  id: string
  name: string
  email: string
}

export interface SessionData {
  examiner: ExaminerData
  access_token: string
  refresh_token: string
  /**
   * Seconds, not an absolute time. Relative is immune to a wrong clock on
   * the examiner's machine, which is not a rare thing on a laptop that has
   * been shut in a bag since the last session.
   */
  expires_in: number
}

/** POST /auth/examiner/refresh */
export interface RefreshBody {
  refresh_token: string
}

/**
 * Rotation: every refresh returns a new refresh token and kills the one
 * presented. Presenting a dead one means it leaked and both copies are now in
 * play, so the portal revokes the whole family and answers 401
 * `invalid_token`. The client treats that as a hard sign-out.
 */
export type RefreshData = Omit<SessionData, 'examiner'>

/** POST /auth/examiner/signout -- Bearer. */
export interface SignOutBody {
  /** True revokes every device's refresh tokens, not only this one's. */
  everywhere: boolean
}

export interface AcknowledgedData {
  ok: boolean
}

// -------------------------------------------------------------- the codes

/**
 * Error codes beyond the ones api/errors.py already defines. PT-041 adds
 * these to `ErrorCode`; renaming any of them is a breaking change, the same
 * as renaming a field.
 *
 * `invalid_code` carries the attempts left in its `detail` ("Two attempts
 * left.") rather than a structured field. The envelope has no place for one,
 * and the only consumer of that number is a sentence shown to a person.
 */
export const AuthErrorCodes = {
  /** Wrong code, attempts remaining. 401. */
  invalidCode: 'invalid_code',
  /** Right code, past its five minutes. 401. */
  codeExpired: 'code_expired',
  /** Attempts exhausted; this code is dead and a new one is needed. 429. */
  tooManyAttempts: 'too_many_attempts',
  /** Sent again inside the minute, or too many from one address. 429. */
  rateLimited: 'rate_limited',
  /** The account exists and an organiser has turned it off. 403. */
  accountDisabled: 'account_disabled',
  /** Refresh token dead, rotated away, or revoked. 401. */
  invalidToken: 'invalid_token',
  /** Access token past its expiry. 401. */
  sessionExpired: 'session_expired',
} as const
