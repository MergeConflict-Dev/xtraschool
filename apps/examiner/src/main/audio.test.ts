import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readAudio } from './audio'
import { closeDatabase, openDatabase, type Database } from './db'

/**
 * Handing a cached recording to the renderer (EX-011).
 *
 * The hash is checked on read, not only on download, and these tests are
 * about why. A file verified when it arrived can still be wrong later -- a
 * half-finished restore, a sync-folder conflict copy, a dropped sector --
 * and the symptom is half a word playing in front of a room of children,
 * which sounds like the app working until the moment it stops.
 */

let dir: string
let audioDir: string
let db: Database

const BYTES = Buffer.from('pretend this is an mp3')
const HASH = createHash('sha256').update(BYTES).digest('hex')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-audio-'))
  audioDir = join(dir, 'audio')
  mkdirSync(audioDir, { recursive: true })
  db = openDatabase({ file: join(dir, 'examiner.db') })

  db.prepare(
    `INSERT INTO words (id, level, scope, word, version, updated_at)
     VALUES ('w-1', 1, 'both', 'atlas', 1, '2026-11-11T00:00:00.000Z')`,
  ).run()
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

function record(path: string, hash = HASH): void {
  db.prepare(
    `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
     VALUES ('w-1', 'british', ?, ?, ?, '2026-11-11T00:00:00.000Z')`,
  ).run(path, BYTES.byteLength, hash)
}

function cachedRows(): number {
  const row = db.prepare(`SELECT count(*) n FROM audio`).get() as { n: number }
  return row.n
}

describe('reading cached audio', () => {
  it('returns the bytes and the hash', () => {
    writeFileSync(join(audioDir, 'a.mp3'), BYTES)
    record('a.mp3')

    const found = readAudio(db, audioDir, 'w-1', 'british')
    expect(found).not.toBeNull()
    expect(Buffer.from(found!.bytes)).toEqual(BYTES)
    expect(found!.hash).toBe(HASH)
  })

  it('returns null for a word with no recording', () => {
    expect(readAudio(db, audioDir, 'w-1', 'british')).toBeNull()
  })

  it('returns null for a word that does not exist', () => {
    expect(readAudio(db, audioDir, 'nobody', 'british')).toBeNull()
  })

  it('forgets a row whose file is not on disk', () => {
    // Somebody cleared the folder, or a backup restored the database
    // without the files. Dropping the row is what makes the next sync
    // fetch it again.
    record('missing.mp3')
    expect(readAudio(db, audioDir, 'w-1', 'british')).toBeNull()
    expect(cachedRows()).toBe(0)
  })

  it('refuses and forgets a file that does not match its hash', () => {
    writeFileSync(join(audioDir, 'a.mp3'), Buffer.from('a different file entirely'))
    record('a.mp3')

    expect(readAudio(db, audioDir, 'w-1', 'british')).toBeNull()
    expect(cachedRows()).toBe(0)
  })

  it('leaves the file alone when it forgets the row', () => {
    // Pruning is the sync's job and runs when nothing is playing; this can
    // be called mid-session with the player holding a handle to the file.
    writeFileSync(join(audioDir, 'a.mp3'), Buffer.from('wrong'))
    record('a.mp3')
    readAudio(db, audioDir, 'w-1', 'british')

    expect(existsSync(join(audioDir, 'a.mp3'))).toBe(true)
  })

  it('does not forget a good row', () => {
    writeFileSync(join(audioDir, 'a.mp3'), BYTES)
    record('a.mp3')
    readAudio(db, audioDir, 'w-1', 'british')
    expect(cachedRows()).toBe(1)
  })

  it('reads a second time after a good read', () => {
    writeFileSync(join(audioDir, 'a.mp3'), BYTES)
    record('a.mp3')
    expect(readAudio(db, audioDir, 'w-1', 'british')).not.toBeNull()
    expect(readAudio(db, audioDir, 'w-1', 'british')).not.toBeNull()
  })
})
