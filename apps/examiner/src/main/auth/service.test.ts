import { beforeEach, describe, expect, it } from 'vitest'

import type { Device } from '../../shared/auth'
import { ApiError, NetworkError, type ApiClient, type RequestOptions } from '../api/client'
import { Endpoint, type RefreshData, type SessionData } from '../api/contract'
import { AuthService } from './service'
import type { SessionStore, StoredRead, StoredSession } from './store'

/**
 * The parts of auth that are worth testing are the ones nobody sees working:
 * what happens when two requests expire at the same moment, and which
 * failures are allowed to sign an examiner out. Both are injected here, so
 * none of this needs Electron, a keyring or a network.
 */

const DEVICE: Device = {
  id: '11111111-2222-3333-4444-555555555555',
  name: 'DESKTOP-TEST',
  platform: 'Windows 10.0.26200',
}

const EXAMINER = { id: 'ex-1', name: 'Rahul Menon', email: 'rahul@school.in' }

const START = Date.parse('2026-11-06T09:00:00.000Z')

/** 15 minutes, which is what the contract's expires_in is modelled on. */
const ACCESS_TTL_SECONDS = 900

function session(overrides: Partial<SessionData> = {}): SessionData {
  return {
    examiner: EXAMINER,
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    expires_in: ACCESS_TTL_SECONDS,
    ...overrides,
  }
}

class FakeStore implements SessionStore {
  stored: StoredSession | null = null
  isAvailable = true
  initial: StoredRead = { kind: 'none' }
  writes = 0

  available(): boolean {
    return this.isAvailable
  }

  read(): StoredRead {
    if (this.stored) return { kind: 'session', session: this.stored }
    return this.initial
  }

  write(next: StoredSession): void {
    this.stored = next
    this.writes += 1
  }

  clear(): void {
    this.stored = null
    this.initial = { kind: 'none' }
  }
}

type Handler = (options: RequestOptions) => unknown

class FakeApi implements ApiClient {
  readonly baseUrl = 'http://portal.test'
  readonly calls: { path: string; options: RequestOptions }[] = []
  private readonly handlers = new Map<string, Handler>()

  on(path: string, handler: Handler): void {
    this.handlers.set(path, handler)
  }

  countOf(path: string): number {
    return this.calls.filter((call) => call.path === path).length
  }

  lastBody(path: string): unknown {
    return [...this.calls].reverse().find((call) => call.path === path)?.options.body
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    this.calls.push({ path, options })
    const handler = this.handlers.get(path)
    if (!handler) throw new Error(`FakeApi has no handler for ${path}`)
    return (await handler(options)) as T
  }
}

describe('AuthService', () => {
  let api: FakeApi
  let store: FakeStore
  let clock: number
  let changes: string[]

  const build = () =>
    new AuthService({
      api,
      store,
      device: DEVICE,
      now: () => clock,
      onChange: (state) => changes.push(state.status),
    })

  /** Signs in through the real code path, so the stored shape is the real one. */
  const signedIn = async (): Promise<AuthService> => {
    api.on(Endpoint.verifyCode, () => session())
    const service = build()
    const result = await service.verifyCode('rahul@school.in', '123456')
    expect(result.ok).toBe(true)
    return service
  }

  beforeEach(() => {
    api = new FakeApi()
    store = new FakeStore()
    clock = START
    changes = []
  })

  describe('where it starts', () => {
    it('is signed out with nothing stored', () => {
      const state = build().state()
      expect(state).toEqual({ status: 'signed-out', reason: 'never', device: DEVICE })
    })

    it('distinguishes credentials it could not decrypt', () => {
      store.initial = { kind: 'unreadable' }
      expect(build().state()).toMatchObject({ status: 'signed-out', reason: 'unreadable' })
    })

    it('says so when the OS will not give it an encryption key', async () => {
      store.isAvailable = false
      const service = build()
      expect(service.state()).toMatchObject({ reason: 'no-secure-storage' })

      // And refuses to start a sign-in it could not keep. Nothing is sent:
      // a code the examiner can never make use of is worse than a refusal.
      const result = await service.requestCode('rahul@school.in')
      expect(result).toMatchObject({ ok: false, error: { code: 'no_secure_storage' } })
      expect(api.calls).toHaveLength(0)
    })

    it('restores a stored session without touching the portal', () => {
      store.stored = {
        examiner: EXAMINER,
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
        accessExpiresAt: START + ACCESS_TTL_SECONDS * 1000,
        signedInAt: new Date(START).toISOString(),
      }
      expect(build().state()).toMatchObject({ status: 'signed-in', examiner: EXAMINER })
      expect(api.calls).toHaveLength(0)
    })
  })

  describe('requesting a code', () => {
    it('rejects an address that cannot be one, without a round trip', async () => {
      const result = await build().requestCode('rahul.school.in')
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_email' } })
      expect(api.calls).toHaveLength(0)
    })

    it('passes the portal its own countdowns through', async () => {
      api.on(Endpoint.requestCode, () => ({ expires_in: 300, resend_in: 60 }))
      const result = await build().requestCode('  rahul@school.in  ')

      expect(result).toEqual({
        ok: true,
        value: { email: 'rahul@school.in', expiresInSeconds: 300, resendInSeconds: 60 },
      })
    })

    it('carries Retry-After out of a rate limit, for the countdown', async () => {
      api.on(Endpoint.requestCode, () => {
        throw new ApiError(429, 'rate_limited', 'Wait a minute before asking for another code.', 42)
      })

      const result = await build().requestCode('rahul@school.in')
      expect(result).toEqual({
        ok: false,
        error: {
          code: 'rate_limited',
          message: 'Wait a minute before asking for another code.',
          retryAfterSeconds: 42,
        },
      })
    })
  })

  describe('verifying a code', () => {
    it('registers the device and keeps the session', async () => {
      const service = await signedIn()

      expect(api.lastBody(Endpoint.verifyCode)).toEqual({
        email: 'rahul@school.in',
        code: '123456',
        device: { id: DEVICE.id, name: DEVICE.name, platform: DEVICE.platform },
      })
      expect(service.state()).toMatchObject({ status: 'signed-in', examiner: EXAMINER })
      expect(store.stored?.accessExpiresAt).toBe(START + ACCESS_TTL_SECONDS * 1000)
      expect(changes).toEqual(['signed-in'])
    })

    it('shows the portal its own words for a wrong code', async () => {
      api.on(Endpoint.verifyCode, () => {
        throw new ApiError(401, 'invalid_code', 'That code is not right. Two attempts left.')
      })

      const result = await build().verifyCode('rahul@school.in', '000000')
      expect(result).toEqual({
        ok: false,
        error: { code: 'invalid_code', message: 'That code is not right. Two attempts left.' },
      })
      expect(store.stored).toBeNull()
    })

    it('does not send a code that is not six digits', async () => {
      const result = await build().verifyCode('rahul@school.in', '12 34')
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_code' } })
      expect(api.countOf(Endpoint.verifyCode)).toBe(0)
    })

    it('accepts a pasted code with spaces in it', async () => {
      api.on(Endpoint.verifyCode, () => session())
      await build().verifyCode('rahul@school.in', '123 456')
      expect(api.lastBody(Endpoint.verifyCode)).toMatchObject({ code: '123456' })
    })
  })

  describe('staying signed in', () => {
    it('uses the stored token while it is still good', async () => {
      const service = await signedIn()
      clock += 60_000

      expect(await service.accessToken()).toBe('access-1')
      expect(api.countOf(Endpoint.refresh)).toBe(0)
    })

    it('refreshes before the token lapses, and rotates what is stored', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => ({
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: ACCESS_TTL_SECONDS,
      }))

      // Inside the margin: not expired yet, which is the point of refreshing
      // here rather than after a 401 nobody needed to provoke.
      clock += (ACCESS_TTL_SECONDS - 30) * 1000

      expect(await service.accessToken()).toBe('access-2')
      expect(api.lastBody(Endpoint.refresh)).toEqual({ refresh_token: 'refresh-1' })
      expect(store.stored).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' })
      expect(store.stored?.accessExpiresAt).toBe(clock + ACCESS_TTL_SECONDS * 1000)
    })

    it('refreshes once when several callers expire together', async () => {
      // The reason the single-flight exists. Rotation kills the refresh token
      // on first use, so a second concurrent refresh would present a dead one
      // -- which the portal is right to read as a leak, and which would
      // revoke the whole family and sign the examiner out mid-session.
      const service = await signedIn()

      let release: ((value: RefreshData) => void) | undefined
      api.on(
        Endpoint.refresh,
        () =>
          new Promise<RefreshData>((resolve) => {
            release = resolve
          }),
      )

      clock += (ACCESS_TTL_SECONDS - 30) * 1000
      const waiting = [service.accessToken(), service.accessToken(), service.accessToken()]

      expect(api.countOf(Endpoint.refresh)).toBe(1)
      release?.({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 })

      expect(await Promise.all(waiting)).toEqual(['access-2', 'access-2', 'access-2'])
      expect(api.countOf(Endpoint.refresh)).toBe(1)
      expect(store.writes).toBe(2) // the sign-in, then the rotation
    })

    it('retries a 401 once with a fresh token', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => ({
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: ACCESS_TTL_SECONDS,
      }))
      api.on('/words', (options) => {
        if (options.token !== 'access-2') throw new ApiError(401, 'session_expired', 'Expired.')
        return { words: 3 }
      })

      expect(await service.authed('/words')).toEqual({ words: 3 })
      expect(api.countOf('/words')).toBe(2)
    })

    it('does not refresh twice when two calls hit a 401 together', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => ({
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: ACCESS_TTL_SECONDS,
      }))
      api.on('/words', (options) => {
        if (options.token !== 'access-2') throw new ApiError(401, 'session_expired', 'Expired.')
        return { words: 3 }
      })

      await Promise.all([service.authed('/words'), service.authed('/words')])
      expect(api.countOf(Endpoint.refresh)).toBe(1)
    })

    it('gives up after one retry rather than looping', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => ({
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: ACCESS_TTL_SECONDS,
      }))
      // A 401 that a new token does not fix -- a missing role, say. Retrying
      // it forever would be a loop nobody could see from the outside.
      api.on('/words', () => {
        throw new ApiError(401, 'forbidden', 'Not an examiner.')
      })

      await expect(service.authed('/words')).rejects.toThrow(ApiError)
      expect(api.countOf('/words')).toBe(2)
    })
  })

  describe('what may sign an examiner out', () => {
    it('signs out when the portal rejects the refresh token', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => {
        throw new ApiError(401, 'invalid_token', 'That sign-in is no longer valid.')
      })

      clock += (ACCESS_TTL_SECONDS - 30) * 1000
      await expect(service.accessToken()).rejects.toThrow(ApiError)

      expect(service.state()).toMatchObject({ status: 'signed-out', reason: 'revoked' })
      expect(store.stored).toBeNull()
      expect(changes).toEqual(['signed-in', 'signed-out'])
    })

    it('stays signed in when the portal cannot be reached', async () => {
      // The rule this whole file is built around. An examiner in a hall with
      // no wifi has to keep their session; the words are already on disk and
      // the exam does not need the network.
      const service = await signedIn()
      api.on(Endpoint.refresh, () => {
        throw new NetworkError('Could not reach the portal')
      })

      clock += (ACCESS_TTL_SECONDS - 30) * 1000
      await expect(service.accessToken()).rejects.toThrow(NetworkError)

      expect(service.state()).toMatchObject({ status: 'signed-in' })
      expect(store.stored).not.toBeNull()
      expect(changes).toEqual(['signed-in'])
    })

    it('stays signed in when the portal is broken', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => {
        throw new ApiError(500, 'internal_error', 'Something went wrong at our end.')
      })

      clock += (ACCESS_TTL_SECONDS - 30) * 1000
      await expect(service.accessToken()).rejects.toThrow(ApiError)
      expect(service.state()).toMatchObject({ status: 'signed-in' })
    })

    it('signs out when the account has been disabled', async () => {
      const service = await signedIn()
      api.on(Endpoint.refresh, () => {
        throw new ApiError(403, 'account_disabled', 'This account has been turned off.')
      })

      clock += (ACCESS_TTL_SECONDS - 30) * 1000
      await expect(service.accessToken()).rejects.toThrow(ApiError)
      expect(service.state()).toMatchObject({ status: 'signed-out', reason: 'revoked' })
    })
  })

  describe('signing out', () => {
    it('tells the portal and clears the machine', async () => {
      const service = await signedIn()
      api.on(Endpoint.signOut, () => ({ ok: true }))

      const result = await service.signOut(true)
      expect(result).toMatchObject({ ok: true, value: { notifiedPortal: true } })
      expect(api.lastBody(Endpoint.signOut)).toEqual({ everywhere: true })
      expect(store.stored).toBeNull()
      expect(service.state()).toMatchObject({ status: 'signed-out', reason: 'signed-out' })
    })

    it('clears the machine even when the portal never hears about it', async () => {
      // A sign-out that leaves the token on disk because the wifi was down is
      // a sign-out that did not happen, on the one machine where the examiner
      // could see that it had not.
      const service = await signedIn()
      api.on(Endpoint.signOut, () => {
        throw new NetworkError('Could not reach the portal')
      })

      const result = await service.signOut(true)
      expect(result).toMatchObject({ ok: true, value: { notifiedPortal: false } })
      expect(store.stored).toBeNull()
      expect(service.state()).toMatchObject({ status: 'signed-out' })
    })
  })
})
