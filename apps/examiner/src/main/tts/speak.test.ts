import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeDatabase, openDatabase, type Database } from '../db'
import type { Piper } from './piper'
import { readOrSpeak } from './speak'

/**
 * Speaking a word into the cache the sync engine already owns.
 *
 * Piper itself is tested in piper.test.ts against the real binary; these use
 * a stub, because what matters here is the bookkeeping: that a spoken word
 * is recorded so it is never spoken twice, that a word nobody has is not
 * invented, and that every failure ends as "no audio" rather than as an
 * exception reaching the stage.
 */

let dir: string
let db: Database
const NOW = '2026-11-13T09:00:00.000Z'

/** The stub and its spy. Returned together so a test asserts on the spy
 *  rather than reading `piper.say`, which is an unbound method. */
function stubPiper(say?: (text: string) => Promise<string | null>) {
  const spy = vi.fn(
    say ??
      ((text: string) => {
        // Stand in for Piper: write a plausible wav where it would.
        const path = join(dir, `${text}.wav`)
        writeFileSync(path, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2048, 7)]))
        return Promise.resolve(path)
      }),
  )
  return { piper: { available: true, say: spy } as unknown as Piper, say: spy }
}

function addWord(id: string, word: string) {
  db.prepare(
    `INSERT INTO words (id, level, scope, word, version, updated_at)
     VALUES (?, 1, 'both', ?, 1, '2026-11-08T10:00:00Z')`,
  ).run(id, word)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-speak-'))
  db = openDatabase({ file: join(dir, 'examiner.db') })
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

describe('readOrSpeak', () => {
  it('speaks a word that has no audio yet', async () => {
    addWord('w-1', 'atlas')
    const { piper, say } = stubPiper()

    const audio = await readOrSpeak(db, piper, dir, 'w-1', () => NOW)

    expect(audio).not.toBeNull()
    expect(audio!.bytes.length).toBeGreaterThan(0)
    expect(say).toHaveBeenCalledWith('atlas')
  })

  it('records it, so the same word is never spoken twice', async () => {
    // The point of writing into the audio table rather than keeping Piper's
    // own file: a word asked in three sessions costs one synthesis.
    addWord('w-1', 'atlas')
    const { piper, say } = stubPiper()

    await readOrSpeak(db, piper, dir, 'w-1', () => NOW)
    await readOrSpeak(db, piper, dir, 'w-1', () => NOW)

    expect(say).toHaveBeenCalledTimes(1)
    const row = db.prepare(`SELECT path, bytes, sha256 FROM audio WHERE word_id = 'w-1'`).get() as {
      path: string
      bytes: number
      sha256: string
    }
    expect(row.bytes).toBeGreaterThan(0)
    expect(existsSync(join(dir, row.path))).toBe(true)
  })

  it('answers null for a word this machine does not have', async () => {
    const { piper, say } = stubPiper()

    await expect(readOrSpeak(db, piper, dir, 'missing', () => NOW)).resolves.toBeNull()
    expect(say).not.toHaveBeenCalled()
  })

  it('does not speak a withdrawn word', async () => {
    // It stays in the table for the sessions that already asked it, but the
    // portal has taken it out of the list and it must not be read aloud.
    addWord('w-1', 'obsolete')
    db.prepare(`UPDATE words SET deleted_at = ? WHERE id = 'w-1'`).run(NOW)
    const { piper, say } = stubPiper()

    await expect(readOrSpeak(db, piper, dir, 'w-1', () => NOW)).resolves.toBeNull()
    expect(say).not.toHaveBeenCalled()
  })

  it('answers null when Piper cannot speak, rather than throwing', async () => {
    // The failure policy. A throw here reaches the stage with a child
    // waiting; null means the system voice reads the word instead.
    addWord('w-1', 'atlas')
    const { piper } = stubPiper(() => Promise.resolve(null))

    await expect(readOrSpeak(db, piper, dir, 'w-1', () => NOW)).resolves.toBeNull()
  })

  it('survives a synthesis that produces an unreadable file', async () => {
    addWord('w-1', 'atlas')
    const { piper } = stubPiper(() => Promise.resolve(join(dir, 'does-not-exist.wav')))

    await expect(readOrSpeak(db, piper, dir, 'w-1', () => NOW)).resolves.toBeNull()
    // Nothing recorded, so the next attempt tries again rather than serving
    // a row that points at nothing.
    const row = db.prepare(`SELECT count(*) AS n FROM audio`).get() as { n: number }
    expect(row.n).toBe(0)
  })
})
