import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Device } from '../../shared/auth'
import { AuthService } from '../auth/service'
import type { SessionStore, StoredRead, StoredSession } from '../auth/store'
import { openDatabase } from '../db'
import { allowedScopes, SETTINGS_ENDPOINT } from '../settings'
import { createApiClient } from './client'
import { Endpoint } from './contract'

/**
 * The client against a real HTTP server.
 *
 * service.test.ts fakes the network, which is right for testing the refresh
 * logic and wrong for testing whether this client can actually read what the
 * portal sends. Everything between a socket and an AuthResult is only
 * exercised here: the `{ data, meta }` envelope, problem+json, Retry-After,
 * and the status codes meaning what the contract says they mean.
 *
 * The server is scripts/fake-portal.mjs, which is the contract in executable
 * form. When PT-041 lands, pointing this file at the real API is how the two
 * implementations get compared -- and until then it at least guarantees the
 * contract has one implementation that satisfies this client.
 */

const SCRIPT = fileURLToPath(new URL('../../../scripts/fake-portal.mjs', import.meta.url))

const DEVICE: Device = {
  id: 'cccccccc-dddd-eeee-ffff-000000000000',
  name: 'DESKTOP-CONTRACT',
  platform: 'Windows 10.0.26200',
}

class MemoryStore implements SessionStore {
  stored: StoredSession | null = null

  available(): boolean {
    return true
  }

  read(): StoredRead {
    return this.stored ? { kind: 'session', session: this.stored } : { kind: 'none' }
  }

  write(session: StoredSession): void {
    this.stored = session
  }

  clear(): void {
    this.stored = null
  }
}

class Portal {
  readonly lines: string[] = []
  url = ''
  /** Set only when running against the real API; codes come from here. */
  private sink: string | undefined
  // stdin is 'ignore' below, which is what makes this type and not
  // ChildProcessWithoutNullStreams.
  #process: ChildProcessByStdio<null, Readable, Readable> | undefined

  async start(): Promise<void> {
    // PT-041 landed, so this suite can be run against the real API rather
    // than the stand-in -- which is the only way to find out whether the two
    // implementations of the contract actually agree. apps/examiner/README.md
    // has the command.
    //
    // The real API emails the code instead of printing it, so a mail-sink
    // directory stands in for the mailbox.
    const real = process.env['CONTRACT_PORTAL_URL']
    if (real) {
      this.url = real
      this.sink = process.env['CONTRACT_MAIL_SINK']
      if (!this.sink) {
        throw new Error('CONTRACT_PORTAL_URL needs CONTRACT_MAIL_SINK to read codes from')
      }
      return
    }

    // Port 0: the OS picks a free one, so this never collides with whatever
    // else the developer has running.
    const child = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, FAKE_PORTAL_PORT: '0', FAKE_PORTAL_ACCESS_TTL: '2' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.#process = child

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      this.lines.push(...chunk.split('\n').filter(Boolean))
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      console.error(`[fake-portal stderr] ${chunk}`)
    })

    const listening = await this.waitFor(/listening on (http:\/\/\S+)/)
    this.url = listening
  }

  /** The code the portal emailed: off its stdout, or out of the mail sink. */
  codeFor(email: string): Promise<string> {
    if (this.sink) return this.codeFromSink(email)
    return this.waitFor(new RegExp(`code for ${email.replace(/[+.]/g, '\\$&')}: (\\d{6})`))
  }

  /**
   * The newest message for this address, and the six digits in it.
   *
   * Newest by modification time rather than by filename: the sink numbers
   * files in the order it wrote them, and a test that signs the same
   * examiner in twice wants the second code.
   */
  private async codeFromSink(email: string, timeoutMs = 10_000): Promise<string> {
    const dir = this.sink as string
    const deadline = Date.now() + timeoutMs
    for (;;) {
      // The sink replaces anything outside [A-Za-z0-9@.-_] with an
      // underscore when it names the file, so `a+b@x` lands as `a_b@x`.
      const safe = email.replace(/[^A-Za-z0-9@.\-_]/g, '_')
      const names = (await readdir(dir).catch((): string[] => [])).filter(
        (name) => name.endsWith('.eml') && name.includes(safe),
      )
      let newest: { name: string; at: number } | null = null
      for (const name of names) {
        const info = await stat(join(dir, name))
        if (!newest || info.mtimeMs > newest.at) newest = { name, at: info.mtimeMs }
      }
      if (newest) {
        const body = await readFile(join(dir, newest.name), 'utf8')
        const match = /\b(\d{6})\b/.exec(body)
        if (match?.[1]) return match[1]
      }
      if (Date.now() > deadline) throw new Error(`No code for ${email} appeared in ${dir}`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  async waitFor(pattern: RegExp, timeoutMs = 5000): Promise<string> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      for (const line of this.lines) {
        const match = pattern.exec(line)
        if (match?.[1]) return match[1]
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${String(pattern)}.\nSaw:\n${this.lines.join('\n')}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  stop(): void {
    // Undefined when targeting the real API, which this suite does not own.
    this.#process?.kill()
  }
}

describe('the examiner auth contract', () => {
  const portal = new Portal()

  beforeAll(async () => {
    await portal.start()
  }, 20_000)

  afterAll(() => {
    portal.stop()
  })

  const service = (store = new MemoryStore()) => ({
    store,
    auth: new AuthService({
      api: createApiClient({ baseUrl: portal.url, fetch: (url, init) => fetch(url, init) }),
      store,
      device: DEVICE,
    }),
  })

  const signIn = async (email: string) => {
    const { auth, store } = service()
    const sent = await auth.requestCode(email)
    expect(sent.ok).toBe(true)
    const verified = await auth.verifyCode(email, await portal.codeFor(email))
    expect(verified).toMatchObject({ ok: true, value: { status: 'signed-in' } })
    return { auth, store }
  }

  it('answers a code request with the countdowns the UI needs', async () => {
    const { auth } = service()
    const result = await auth.requestCode('asha@school.in')

    expect(result).toEqual({
      ok: true,
      value: { email: 'asha@school.in', expiresInSeconds: 300, resendInSeconds: 60 },
    })
  })

  it('rate limits a second request and says how long to wait', async () => {
    const { auth } = service()
    await auth.requestCode('ravi@school.in')
    const second = await auth.requestCode('ravi@school.in')

    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.error.code).toBe('rate_limited')
    // Read off the Retry-After header, which is the whole reason the client
    // bothers to parse it.
    expect(second.error.retryAfterSeconds).toBeGreaterThan(0)
    expect(second.error.retryAfterSeconds).toBeLessThanOrEqual(60)
  })

  it('counts down the attempts on a wrong code', async () => {
    const { auth } = service()
    await auth.requestCode('meera@school.in')

    const wrong = await auth.verifyCode('meera@school.in', '000000')
    expect(wrong.ok).toBe(false)
    if (wrong.ok) return
    expect(wrong.error.code).toBe('invalid_code')
    // The portal writes the sentence, including the number of attempts left.
    expect(wrong.error.message).toMatch(/attempts left/i)
  })

  it('signs in with the right code and registers the device', async () => {
    const { auth, store } = await signIn('rahul@school.in')

    expect(auth.state()).toMatchObject({
      status: 'signed-in',
      examiner: { email: 'rahul@school.in' },
      device: { name: 'DESKTOP-CONTRACT' },
    })
    expect(store.stored?.refreshToken).toBeTruthy()

    const me = await auth.authed<{ device: { name: string } }>(Endpoint.me, { method: 'GET' })
    expect(me.device.name).toBe('DESKTOP-CONTRACT')
  })

  it('rotates the refresh token, and the old one is then dead', async () => {
    const { auth, store } = await signIn('rotate@school.in')
    const first = store.stored?.refreshToken

    // Access tokens last 2s here, so waiting puts the next call inside the
    // refresh margin and the refresh happens for real.
    await new Promise((resolve) => setTimeout(resolve, 2100))
    await auth.authed(Endpoint.me, { method: 'GET' })

    const second = store.stored?.refreshToken
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)

    // Presenting the rotated-away token is how a leak announces itself.
    const replay = await fetch(`${portal.url}${Endpoint.refresh}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: first }),
    })
    expect(replay.status).toBe(401)
    expect(((await replay.json()) as { code: string }).code).toBe('invalid_token')
  })

  it('refuses a disabled account at the point of verifying', async () => {
    const { auth } = service()
    const email = 'suspended+disabled@school.in'
    await auth.requestCode(email)

    const result = await auth.verifyCode(email, await portal.codeFor(email))
    expect(result).toMatchObject({ ok: false, error: { code: 'account_disabled' } })
  })

  it('reads which contests the portal allows', async () => {
    // settings.test.ts mocks `authed`, which cannot tell a GET from a POST
    // -- and a POST here answers 404, which main/settings.ts is written to
    // treat as "the portal is unreachable". The app would then fall back to
    // offering both contests for ever and never say anything was wrong.
    // Only a real socket catches that, so this goes through the real path.
    const { auth } = await signIn('scopes@school.in')
    const dir = mkdtempSync(join(tmpdir(), 'examiner-contract-'))
    const db = openDatabase({ file: join(dir, 'test.db') })

    try {
      const allowed = await allowedScopes({
        db,
        authed: (path, options) => auth.authed(path, options),
      })

      expect(allowed).toEqual({ scopes: ['state', 'national'], stale: false })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('will not say which contests are allowed to a stranger', async () => {
    // It is not a secret, but it is per-installation and the laptop asking
    // is one that has been signed in to this portal.
    const answer = await fetch(`${portal.url}${SETTINGS_ENDPOINT}`)

    expect(answer.status).toBe(401)
  })

  it('signs out everywhere, and the refresh token stops working', async () => {
    const { auth, store } = await signIn('out@school.in')
    const refreshToken = store.stored?.refreshToken

    const result = await auth.signOut(true)
    expect(result).toMatchObject({ ok: true, value: { notifiedPortal: true } })
    expect(store.stored).toBeNull()

    const afterwards = await fetch(`${portal.url}${Endpoint.refresh}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    })
    expect(afterwards.status).toBe(401)
  })
})
