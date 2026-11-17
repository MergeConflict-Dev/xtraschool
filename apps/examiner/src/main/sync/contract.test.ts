import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Device } from '../../shared/auth'
import { createApiClient } from '../api/client'
import { AuthService } from '../auth/service'
import type { SessionStore, StoredRead, StoredSession } from '../auth/store'
import { closeDatabase, openDatabase, type Database } from '../db'
import { readVersion } from './apply'
import { SyncService } from './index'

/**
 * The sync engine against a real HTTP server.
 *
 * sync.test.ts fakes the network, which is right for testing how a delta is
 * applied and wrong for testing whether this engine can read what the portal
 * sends. Paging, the envelope, the version only advancing, deletions
 * arriving as ids and a session upload that is idempotent are only exercised
 * here.
 *
 * The server is scripts/fake-portal.mjs, the contract in executable form.
 * When PT-042 lands, pointing this file at the real API is how the two
 * implementations get compared -- and until then it guarantees the contract
 * has one implementation this engine is satisfied by.
 */

const SCRIPT = fileURLToPath(new URL('../../../scripts/fake-portal.mjs', import.meta.url))

const DEVICE: Device = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  name: 'DESKTOP-SYNC',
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
  #process: ChildProcessByStdio<null, Readable, Readable> | undefined

  async start(): Promise<void> {
    const child = spawn(process.execPath, [SCRIPT], {
      // A small page, so paging is exercised by ten seeded words rather than
      // by seeding five hundred.
      env: { ...process.env, FAKE_PORTAL_PORT: '0' },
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
    this.url = await this.waitFor(/listening on (http:\/\/\S+)/)
  }

  codeFor(email: string): Promise<string> {
    return this.waitFor(new RegExp(`code for ${email.replace(/[+.]/g, '\\$&')}: (\\d{6})`))
  }

  async post(path: string): Promise<void> {
    await fetch(`${this.url}${path}`, { method: 'POST' })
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
    this.#process?.kill()
  }
}

describe('the examiner sync contract', () => {
  const portal = new Portal()
  let dir: string
  let db: Database

  beforeAll(async () => {
    await portal.start()
  }, 20_000)

  afterAll(() => {
    portal.stop()
  })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'es-sync-contract-'))
    db = openDatabase({ file: join(dir, 'examiner.db') })
  })

  afterEach(() => {
    closeDatabase(db)
    rmSync(dir, { recursive: true, force: true })
  })

  async function signedInSync(options: { sessionRunning?: () => boolean } = {}) {
    const auth = new AuthService({
      api: createApiClient({ baseUrl: portal.url, fetch: (url, init) => fetch(url, init) }),
      store: new MemoryStore(),
      device: DEVICE,
    })
    const email = `sync${Math.random().toString(36).slice(2, 8)}@school.in`
    await auth.requestCode(email)
    const verified = await auth.verifyCode(email, await portal.codeFor(email))
    expect(verified.ok).toBe(true)

    return new SyncService({
      db,
      auth,
      userDataDir: dir,
      fetch: (url, init) => fetch(url, init),
      now: () => new Date(),
      onProgress: () => {},
      sessionRunning: options.sessionRunning ?? (() => false),
      deviceId: DEVICE.id,
    })
  }

  function wordCount(): number {
    const row = db.prepare(`SELECT count(*) n FROM words WHERE deleted_at IS NULL`).get() as {
      n: number
    }
    return row.n
  }

  it('pulls the whole list on a first sync', async () => {
    const sync = await signedInSync()
    const outcome = await sync.sync()

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    // At least the seeded ten. The stub is one process for the whole file,
    // so a test that ran earlier may have added more -- asserting an exact
    // number here would make this test depend on the order of the others.
    expect(outcome.words.added).toBeGreaterThanOrEqual(10)
    expect(wordCount()).toBe(outcome.words.added)
    expect(readVersion(db)).toBeGreaterThan(0)
  }, 20_000)

  it('is a no-op the second time', async () => {
    // The whole point of `since`. A sync that re-fetched the list every time
    // would make the 60-second poll a download.
    const sync = await signedInSync()
    await sync.sync()
    const again = await sync.sync()

    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.words).toEqual({ added: 0, updated: 0, deleted: 0 })
  }, 20_000)

  it('picks up a word added since', async () => {
    const sync = await signedInSync()
    await sync.sync()
    const before = wordCount()
    await portal.post('/dev/add-word')

    const outcome = await sync.sync()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.words.added).toBe(1)
    expect(wordCount()).toBe(before + 1)
  }, 20_000)

  it('withdraws a word the portal retired', async () => {
    const sync = await signedInSync()
    await sync.sync()
    const before = wordCount()
    await portal.post('/dev/withdraw-word')

    const outcome = await sync.sync()
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.words.deleted).toBe(1)
    expect(wordCount()).toBe(before - 1)
    // The row stays, soft-deleted: a finished session still refers to it,
    // and session_words denormalises the text so the record cannot change.
    const total = db.prepare(`SELECT count(*) n FROM words`).get() as { n: number }
    expect(total.n).toBe(before)
  }, 20_000)

  it('reports where it got to', async () => {
    const sync = await signedInSync()
    await sync.sync()
    const state = sync.state()

    expect(state.running).toBe(false)
    expect(state.lastSyncedAt).not.toBeNull()
    expect(state.version).toBeGreaterThan(0)
  }, 20_000)

  it('answers the 60-second poll', async () => {
    const sync = await signedInSync()
    await sync.sync()

    expect(await sync.status()).toMatchObject({ has_updates: false, pending: 0 })
    await portal.post('/dev/add-word')
    expect(await sync.status()).toMatchObject({ has_updates: true, pending: 1 })
  }, 20_000)

  it('refuses to sync while a session is running', async () => {
    // Not queued, refused. A sync landing mid-session takes the disk and the
    // network at the moment the examiner least wants either.
    const sync = await signedInSync({ sessionRunning: () => true })
    expect(await sync.sync()).toEqual({ ok: false, reason: 'session_running' })
    expect(wordCount()).toBe(0)
  }, 20_000)

  it('does not poll while a session is running either', async () => {
    const sync = await signedInSync({ sessionRunning: () => true })
    expect(await sync.status()).toBeNull()
  }, 20_000)

  it('hands two callers the same sync rather than running two', async () => {
    // Two concurrent syncs would both read the same starting version, fetch
    // overlapping pages and write each other's words.
    const sync = await signedInSync()
    const [first, second] = await Promise.all([sync.sync(), sync.sync()])

    // The same object, because the second caller was handed the first
    // caller's promise rather than starting a sync of its own.
    expect(first).toEqual(second)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    // Every word landed exactly once. Two syncs racing would have applied
    // overlapping pages and counted some of them twice.
    expect(wordCount()).toBe(first.words.added)
  }, 20_000)

  it('uploads a session and is idempotent about it', async () => {
    const sync = await signedInSync()
    const upload = {
      id: 'session-contract-1',
      scope: 'state' as const,
      started_level: 1 as const,
      started_at: '2026-11-11T09:00:00.000Z',
      ended_at: '2026-11-11T09:12:00.000Z',
      device_id: DEVICE.id,
      words: [
        {
          seq: 1,
          word_id: 'w-1',
          level: 1 as const,
          word: 'atlas',
          plays: 2,
          asked_at: '2026-11-11T09:01:00.000Z',
        },
      ],
    }

    db.prepare(
      `INSERT INTO sessions (id, scope, started_level, started_at, ended_at)
       VALUES (?, 'state', 1, ?, ?)`,
    ).run(upload.id, upload.started_at, upload.ended_at)

    expect((await sync.uploadSession(upload)).ok).toBe(true)
    const row = db.prepare(`SELECT uploaded_at FROM sessions WHERE id = ?`).get(upload.id) as {
      uploaded_at: string | null
    }
    expect(row.uploaded_at).not.toBeNull()

    // The retry a timeout causes. The portal updates its row rather than
    // recording the child twice.
    expect((await sync.uploadSession(upload)).ok).toBe(true)
  }, 20_000)

  it('reports being offline rather than signing anyone out', async () => {
    // This app is built so a session runs start to finish with the network
    // down. An examiner who loses wifi in a school hall and finds themselves
    // signed out has lost the session they came to run.
    const auth = new AuthService({
      api: createApiClient({
        baseUrl: 'http://127.0.0.1:9',
        fetch: (url, init) => fetch(url, init),
      }),
      store: new MemoryStore(),
      device: DEVICE,
    })
    const sync = new SyncService({
      db,
      auth,
      userDataDir: dir,
      fetch: (url, init) => fetch(url, init),
      now: () => new Date(),
      onProgress: () => {},
      sessionRunning: () => false,
      deviceId: DEVICE.id,
    })

    const outcome = await sync.sync()
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.reason).not.toBe('signed_out')
  }, 20_000)
})
