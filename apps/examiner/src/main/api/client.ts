/**
 * The HTTP layer, and the three outcomes it has to keep apart.
 *
 *   1. It worked        -> the unwrapped `data` from the envelope.
 *   2. The portal said no -> ApiError, carrying the stable `code`.
 *   3. We never reached it -> NetworkError.
 *
 * Collapsing 2 and 3 into "request failed" is the mistake that would hurt
 * most here. An examiner in a school hall with no wifi must stay signed in;
 * an examiner whose refresh token the portal revoked must not. Only the
 * portal's own answer may sign anyone out, so the type system keeps the two
 * apart all the way up to the caller.
 */

/** The portal answered, and the answer was no. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** The stable machine code from the problem body. */
    readonly code: string,
    /** The portal's own sentence for the examiner. */
    readonly detail: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`${status} ${code}: ${detail}`)
    this.name = 'ApiError'
  }
}

/** We never got an answer: no network, no DNS, timed out, TLS refused. */
export class NetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'NetworkError'
  }
}

/** No portal address is configured in this build. See main/config.ts. */
export class NotConfiguredError extends Error {
  constructor() {
    super('No portal address is configured')
    this.name = 'NotConfiguredError'
  }
}

/**
 * Injected rather than imported, for two reasons.
 *
 * In the app this is Electron's `net.fetch`, not Node's global, and the
 * difference is not cosmetic: net.fetch goes through Chromium's network
 * stack, so it honours the Windows proxy configuration and the Windows
 * certificate store. Examiners sit on school and office networks behind
 * proxies that terminate TLS with a root certificate installed by the
 * administrator -- present to Chromium, absent from Node's bundled CA list.
 * Node's fetch fails there with a certificate error nobody can act on.
 *
 * In tests it is a function, which is why none of this needs Electron.
 */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface RequestOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  /** Sent as `Authorization: Bearer`. Omitted for the unauthenticated calls. */
  token?: string
  signal?: AbortSignal
}

export interface ApiClient {
  readonly baseUrl: string
  /** Path only; see api/contract.ts for the ones that exist. */
  request<T>(path: string, options?: RequestOptions): Promise<T>
}

export interface ApiClientOptions {
  /** Empty means the build has no portal configured; every call then fails. */
  baseUrl: string
  fetch: FetchLike
  /**
   * Generous on purpose. The alternative to waiting is telling an examiner
   * their sign-in failed when it was merely slow, and a retry costs them a
   * fresh code.
   */
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 20_000

/** `Retry-After` is seconds or an HTTP date. Both appear in the wild. */
function retryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined

  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds)

  const at = Date.parse(header)
  if (Number.isNaN(at)) return undefined
  return Math.max(0, Math.ceil((at - Date.now()) / 1000))
}

interface Problem {
  code?: unknown
  detail?: unknown
}

export function createApiClient({
  baseUrl,
  fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: ApiClientOptions): ApiClient {
  // Trailing slash removed and the path appended as a string rather than
  // through `new URL(path, base)`, which resolves a leading-slash path
  // against the origin and silently drops any path prefix in the base --
  // https://portal.example/api + /auth/examiner/me would call
  // https://portal.example/auth/examiner/me.
  const root = baseUrl.replace(/\/+$/, '')

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    if (!root) throw new NotConfiguredError()

    const { method = 'POST', body, token, signal } = options

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = `Bearer ${token}`

    const init: RequestInit = {
      method,
      headers,
      // There is no cookie session here and nothing to send one to. Saying so
      // keeps a stray Set-Cookie from the portal out of the picture entirely.
      credentials: 'omit',
      signal: signal ?? AbortSignal.timeout(timeoutMs),
    }
    if (body !== undefined) init.body = JSON.stringify(body)

    let response: Response
    try {
      response = await fetch(`${root}${path}`, init)
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError'
      throw new NetworkError(
        timedOut
          ? `The portal did not answer within ${timeoutMs / 1000}s`
          : 'Could not reach the portal',
        { cause: err },
      )
    }

    // Read once. A problem body and a success body are both JSON, and a
    // Response body can only be consumed a single time.
    const text = await response.text()
    let parsed: unknown = undefined
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        // Left undefined. A proxy's HTML error page lands here, and it is
        // worth not pretending it was a structured answer.
      }
    }

    if (!response.ok) {
      const problem = (parsed ?? {}) as Problem
      const code = typeof problem.code === 'string' ? problem.code : 'internal_error'
      const detail =
        typeof problem.detail === 'string' && problem.detail
          ? problem.detail
          : 'The portal returned an error with no explanation.'
      throw new ApiError(
        response.status,
        code,
        detail,
        retryAfterSeconds(response.headers.get('Retry-After')),
      )
    }

    const envelope = parsed as { data?: unknown } | undefined
    if (!envelope || typeof envelope !== 'object' || !('data' in envelope)) {
      // A 200 that is not the shape the API promises. Treated as a server
      // fault rather than crashing on a property of undefined three frames up.
      //
      // HTML gets its own sentence because it has one overwhelmingly likely
      // cause and the generic wording hides it. The portal's host rewrites
      // /api/** to the API and serves index.html for everything else, so a
      // base URL missing the /api prefix answers every call with 200 and a
      // page -- which reads as a broken server rather than a wrong address.
      const html = (response.headers.get('Content-Type') ?? '').includes('text/html')
      throw new ApiError(
        response.status,
        'internal_error',
        html
          ? 'That address is not the portal API, so this build cannot sign anyone in. Report the version to whoever built it.'
          : 'The portal sent a response this version does not understand.',
      )
    }

    return envelope.data as T
  }

  return { baseUrl: root, request }
}
