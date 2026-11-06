import type {
  AuthError,
  AuthErrorCode,
  AuthResult,
  AuthState,
  CodeSent,
  Device,
  SignedOut,
  SignedOutReason,
} from '../../shared/auth'
import {
  ApiError,
  NetworkError,
  NotConfiguredError,
  type ApiClient,
  type RequestOptions,
} from '../api/client'
import {
  Endpoint,
  OTP_POLICY,
  type AcknowledgedData,
  type RefreshData,
  type RequestCodeData,
  type SessionData,
} from '../api/contract'
import type { SessionStore, StoredSession } from './store'

/**
 * Sign in, stay signed in, sign out.
 *
 * Dependencies are injected so that the whole of this file runs under plain
 * Node in the tests: no Electron, no safeStorage, no network. What is left is
 * the part worth testing -- the refresh dance, and the rule about what may
 * and may not sign an examiner out.
 *
 * That rule, since the rest follows from it: **only the portal's own answer
 * signs anyone out.** Not a timeout, not a refused connection, not a 500.
 * This app is built so a session can run start to finish with the network
 * down, and an examiner who loses wifi in a school hall and finds themselves
 * signed out has lost the session they came to run.
 */

/**
 * Refresh this long before the access token actually lapses, rather than
 * waiting for the 401. It saves a round trip that was guaranteed to fail on
 * every call that straddles the expiry, and it absorbs the second or two a
 * request spends in flight.
 */
const REFRESH_MARGIN_MS = 60_000

export interface AuthServiceOptions {
  api: ApiClient
  store: SessionStore
  device: Device
  /** Injected for the tests, which move time rather than wait for it. */
  now?: () => number
  /** Called on every state change, including the ones nobody asked for. */
  onChange?: (state: AuthState) => void
}

export class AuthService {
  readonly #api: ApiClient
  readonly #store: SessionStore
  readonly #device: Device
  readonly #now: () => number
  readonly #onChange: (state: AuthState) => void

  #session: StoredSession | null = null
  #reason: SignedOutReason = 'never'

  /**
   * The single in-flight refresh.
   *
   * Without it, three requests that expire together fire three refreshes.
   * Rotation kills the refresh token after the first, so the other two
   * present a dead one, the portal reads that as a leaked token and revokes
   * the family -- and the examiner is signed out by their own app working
   * correctly three times at once.
   */
  #refreshing: Promise<string> | null = null

  constructor({ api, store, device, now = Date.now, onChange = () => {} }: AuthServiceOptions) {
    this.#api = api
    this.#store = store
    this.#device = device
    this.#now = now
    this.#onChange = onChange

    if (!store.available()) {
      this.#reason = 'no-secure-storage'
      return
    }

    const read = store.read()
    if (read.kind === 'session') this.#session = read.session
    else if (read.kind === 'unreadable') this.#reason = 'unreadable'
  }

  state(): AuthState {
    if (this.#session) {
      return {
        status: 'signed-in',
        examiner: this.#session.examiner,
        device: this.#device,
        since: this.#session.signedInAt,
      }
    }
    return { status: 'signed-out', reason: this.#reason, device: this.#device }
  }

  // ------------------------------------------------------------ signing in

  async requestCode(email: string): Promise<AuthResult<CodeSent>> {
    const address = email.trim()
    if (!looksLikeEmail(address)) {
      return failure({
        code: 'invalid_email',
        message: 'Enter the email address your organiser set up for you.',
      })
    }
    if (!this.#store.available()) return failure(NO_SECURE_STORAGE)

    try {
      const data = await this.#api.request<RequestCodeData>(Endpoint.requestCode, {
        body: { email: address },
      })
      return {
        ok: true,
        value: {
          email: address,
          expiresInSeconds: data.expires_in,
          resendInSeconds: data.resend_in,
        },
      }
    } catch (err) {
      return failure(translate(err))
    }
  }

  async verifyCode(email: string, code: string): Promise<AuthResult<AuthState>> {
    const digits = code.replace(/\D/g, '')
    if (digits.length !== OTP_POLICY.digits) {
      return failure({
        code: 'invalid_code',
        message: 'The code is six digits.',
      })
    }
    if (!this.#store.available()) return failure(NO_SECURE_STORAGE)

    try {
      const data = await this.#api.request<SessionData>(Endpoint.verifyCode, {
        body: {
          email: email.trim(),
          code: digits,
          device: {
            id: this.#device.id,
            name: this.#device.name,
            platform: this.#device.platform,
          },
        },
      })

      const session: StoredSession = {
        examiner: data.examiner,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        accessExpiresAt: this.#now() + data.expires_in * 1000,
        signedInAt: new Date(this.#now()).toISOString(),
      }
      this.#store.write(session)
      this.#session = session

      const state = this.state()
      this.#onChange(state)
      return { ok: true, value: state }
    } catch (err) {
      return failure(translate(err))
    }
  }

  // ----------------------------------------------------------- signing out

  /**
   * Clears this machine either way; `everywhere` also asks the portal to
   * revoke the other devices.
   *
   * The local clear does not wait on the portal answering. A sign-out that
   * leaves the token on disk because the wifi was down is a sign-out that did
   * not happen, on the one machine where the examiner could see that it had
   * not. What the portal's silence does change is what we tell them:
   * `notifiedPortal` is false, and the UI says the other devices are still
   * signed in rather than letting them believe otherwise.
   */
  async signOut(everywhere = false): Promise<AuthResult<SignedOut>> {
    let notifiedPortal = false

    if (this.#session) {
      try {
        const token = await this.accessToken()
        await this.#api.request<AcknowledgedData>(Endpoint.signOut, {
          body: { everywhere },
          token,
        })
        notifiedPortal = true
      } catch (err) {
        // Includes the case where the refresh token had already been revoked,
        // in which case the portal has done the work and this is academic.
        console.warn(`[auth] sign-out was not acknowledged by the portal: ${String(err)}`)
      }
    }

    this.#signOutLocally('signed-out')
    return { ok: true, value: { state: this.state(), notifiedPortal } }
  }

  // ---------------------------------------------------- authenticated calls

  /**
   * A valid access token, refreshing first if it is close to lapsing.
   *
   * Throws when nobody is signed in: that is a bug in the caller, not a
   * condition to handle. EX-004 reaches this through `authed`.
   */
  async accessToken(): Promise<string> {
    const session = this.#session
    if (!session) throw new Error('Not signed in')
    if (session.accessExpiresAt - this.#now() > REFRESH_MARGIN_MS) return session.accessToken
    return this.#refresh(session.accessToken)
  }

  /** The entry point for every authenticated request the app makes. */
  async authed<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const token = await this.accessToken()
    try {
      return await this.#api.request<T>(path, { ...options, token })
    } catch (err) {
      // One retry, and only for a 401. A second 401 carrying a token the
      // portal issued moments ago is not an expiry problem -- a missing role,
      // say -- and retrying that forever is a loop.
      if (!(err instanceof ApiError) || err.status !== 401) throw err
      const refreshed = await this.#refresh(token)
      return this.#api.request<T>(path, { ...options, token: refreshed })
    }
  }

  // ----------------------------------------------------------- the refresh

  async #refresh(usedToken: string): Promise<string> {
    // Somebody already refreshed while this caller was in flight, so the
    // token it was holding is merely out of date. Handing back the current
    // one avoids spending a perfectly good refresh token on a non-problem.
    const current = this.#session
    if (current && current.accessToken !== usedToken) return current.accessToken

    this.#refreshing ??= this.#performRefresh().finally(() => {
      this.#refreshing = null
    })
    return this.#refreshing
  }

  async #performRefresh(): Promise<string> {
    const session = this.#session
    if (!session) throw new Error('Not signed in')

    try {
      const data = await this.#api.request<RefreshData>(Endpoint.refresh, {
        body: { refresh_token: session.refreshToken },
      })

      const next: StoredSession = {
        ...session,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        accessExpiresAt: this.#now() + data.expires_in * 1000,
      }
      // Written before it is handed out. A crash between the portal rotating
      // and this line costs the session, which signing in recovers; the other
      // order would put a token into use that is not on disk.
      this.#store.write(next)
      this.#session = next
      return next.accessToken
    } catch (err) {
      if (err instanceof ApiError && rejectsCredentials(err)) {
        // The portal said no. That is the only thing allowed to do this.
        this.#signOutLocally('revoked')
      }
      throw err
    }
  }

  #signOutLocally(reason: SignedOutReason): void {
    this.#store.clear()
    this.#session = null
    this.#reason = reason
    this.#refreshing = null
    this.#onChange(this.state())
  }
}

// ------------------------------------------------------------- translation

const NO_SECURE_STORAGE: AuthError = {
  code: 'no_secure_storage',
  message:
    'Windows will not give this app a key to encrypt your sign-in with, so it cannot keep you signed in. Ask your organiser for help with this computer.',
}

/**
 * Not validation -- the portal validates with Pydantic and is the authority.
 * This catches the empty box and the missing @, so an obvious typo costs a
 * keystroke rather than a round trip and five minutes of waiting for a code
 * that was never sent to anybody.
 */
function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

function failure(error: AuthError): AuthResult<never> {
  return { ok: false, error }
}

/** A 401 or 403 that means these credentials are finished, not retryable. */
function rejectsCredentials(err: ApiError): boolean {
  if (err.status === 403) return err.code === 'account_disabled'
  return err.status === 401
}

const CODE_MAP: Record<string, AuthErrorCode> = {
  invalid_code: 'invalid_code',
  code_expired: 'code_expired',
  too_many_attempts: 'too_many_attempts',
  rate_limited: 'rate_limited',
  account_disabled: 'account_disabled',
  validation_failed: 'invalid_email',
}

/**
 * Turns whatever came back into something the sign-in screen can act on.
 *
 * Where the portal wrote a sentence, that sentence is what the examiner
 * reads: api/errors.py puts the plain-words explanation in `detail` precisely
 * so that every client does not reinvent it, and the portal is the only side
 * that knows how many attempts are left.
 */
function translate(err: unknown): AuthError {
  if (err instanceof NotConfiguredError) {
    return {
      code: 'not_configured',
      message:
        'This copy of the app has no portal address set. Reinstall it from the link your organiser sent.',
    }
  }

  if (err instanceof NetworkError) {
    return {
      code: 'offline',
      message: 'Could not reach the portal. Check this computer is online and try again.',
    }
  }

  if (err instanceof ApiError) {
    const code = CODE_MAP[err.code] ?? 'server_error'
    return err.retryAfterSeconds === undefined
      ? { code, message: err.detail }
      : { code, message: err.detail, retryAfterSeconds: err.retryAfterSeconds }
  }

  console.error('[auth] unexpected failure', err)
  return {
    code: 'server_error',
    message: 'Something went wrong signing in. Try again in a moment.',
  }
}
