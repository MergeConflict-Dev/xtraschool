/**
 * What the renderer is allowed to know about who is signed in.
 *
 * Not the tokens. Neither the access token nor the refresh token crosses the
 * contextBridge: the main process holds both, makes every authenticated
 * request itself, and hands the renderer the answer. A token in the
 * renderer's heap is a token any dependency in the React tree can read, and
 * the renderer is the half of this app most likely to grow dependencies.
 *
 * Imports nothing, like the rest of src/shared -- the renderer compiles this
 * file too.
 */

/** The person. Comes from the portal, which creates the account on the
 *  first code request if the address is unclaimed (ADR 0009). */
export interface Examiner {
  id: string
  name: string
  email: string
}

/**
 * This installation, as the portal's device list shows it. The id is
 * generated here and kept across sign-outs, so signing in twice on one
 * machine updates one row rather than adding a second.
 */
export interface Device {
  id: string
  /** The computer's hostname, which is what an organiser will recognise. */
  name: string
  /** e.g. 'Windows 10.0.26200'. Shown in the device list beside the name. */
  platform: string
}

/**
 * Why there is no session. The examiner sees a different line for each, and
 * `revoked` is the one that matters: it means the portal rejected us, not
 * that we failed to reach it. Being offline must never sign anyone out --
 * this app is built to run a whole session with no network.
 */
export type SignedOutReason =
  'never' | 'signed-out' | 'revoked' | 'unreadable' | 'no-secure-storage'

export type AuthState =
  | { status: 'signed-in'; examiner: Examiner; device: Device; since: string }
  | { status: 'signed-out'; reason: SignedOutReason; device: Device }

/**
 * Stable codes the renderer switches on. The accompanying `message` is what
 * it shows -- written by whoever knows the detail, which for anything the
 * portal decides is the portal (DESIGN.md 5: say what happened and how to
 * fix it).
 */
export type AuthErrorCode =
  | 'invalid_email'
  | 'invalid_code'
  | 'code_expired'
  | 'too_many_attempts'
  | 'rate_limited'
  | 'account_disabled'
  | 'offline'
  | 'not_configured'
  | 'server_error'
  | 'no_secure_storage'

export interface AuthError {
  code: AuthErrorCode
  /** A whole sentence, already addressed to the examiner. */
  message: string
  /** Present on rate_limited and too_many_attempts. Drives the countdown. */
  retryAfterSeconds?: number
}

/**
 * Results, not exceptions, across the bridge.
 *
 * `ipcMain.handle` serialises a thrown Error down to its message and wraps
 * that in "Error invoking remote method ...". Every custom field is lost, so
 * a renderer that needs to tell a wrong code from a rate limit cannot. A
 * failure the UI is expected to handle is a value; only bugs throw.
 */
export type AuthResult<T> = { ok: true; value: T } | { ok: false; error: AuthError }

export interface CodeSent {
  email: string
  /** How long the code is good for. Five minutes, decided by the portal. */
  expiresInSeconds: number
  /** How long until Resend is allowed again. One minute, likewise. */
  resendInSeconds: number
}

export interface SignedOut {
  state: AuthState
  /**
   * False when the portal could not be reached. The local tokens are gone
   * either way; what differs is whether the portal revoked them. It only
   * changes what we tell the examiner after "sign out everywhere", where a
   * silent failure would leave them believing the other devices are out.
   */
  notifiedPortal: boolean
}
