import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeDatabase, openDatabase, type Database } from '../db'
import { buildUpload, pendingUploads, uploadState } from './sessions'

/**
 * Turning a finished session into something to upload (EX-012).
 *
 * Everything here reads from the database rather than from the engine's
 * memory, because the upload that matters most is the retry days later, in
 * a process that never ran the session.
 */

let dir: string
let db: Database

const DEVICE = 'device-1'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-upload-'))
  db = openDatabase({ file: join(dir, 'examiner.db') })
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

function session(
  id: string,
  options: { ended?: string | null; uploaded?: string | null; startedAt?: string } = {},
): void {
  db.prepare(
    `INSERT INTO sessions (id, scope, started_level, started_at, ended_at, uploaded_at)
     VALUES (?, 'both', 1, ?, ?, ?)`,
  ).run(
    id,
    options.startedAt ?? '2026-11-11T09:00:00.000Z',
    options.ended === undefined ? '2026-11-11T09:12:00.000Z' : options.ended,
    options.uploaded ?? null,
  )
}

function asked(sessionId: string, seq: number, word: string, plays = 1): void {
  db.prepare(
    `INSERT INTO session_words (session_id, seq, word_id, level, word, plays, asked_at)
     VALUES (?, ?, ?, 1, ?, ?, '2026-11-11T09:01:00.000Z')`,
  ).run(sessionId, seq, `w-${seq}`, word, plays)
}

describe('building an upload', () => {
  it('carries the session and its words', () => {
    session('s1')
    asked('s1', 1, 'atlas', 2)
    asked('s1', 2, 'bicycle')

    const upload = buildUpload(db, 's1', DEVICE)
    expect(upload).toMatchObject({
      id: 's1',
      scope: 'both',
      started_level: 1,
      device_id: DEVICE,
    })
    expect(upload?.words.map((w) => w.word)).toEqual(['atlas', 'bicycle'])
    expect(upload?.words[0]?.plays).toBe(2)
  })

  it('keeps the words in the order they were asked', () => {
    // The order is the record. A report that reshuffles them is a report
    // about a session that did not happen.
    session('s1')
    asked('s1', 3, 'charlie')
    asked('s1', 1, 'alpha')
    asked('s1', 2, 'bravo')
    expect(buildUpload(db, 's1', DEVICE)?.words.map((w) => w.word)).toEqual([
      'alpha',
      'bravo',
      'charlie',
    ])
  })

  it('refuses a session that has not ended', () => {
    // Not a result: a laptop that was closed.
    session('s1', { ended: null })
    expect(buildUpload(db, 's1', DEVICE)).toBeNull()
  })

  it('refuses a session that is not there', () => {
    expect(buildUpload(db, 'nobody', DEVICE)).toBeNull()
  })

  it('builds an upload for a session with no words', () => {
    // An examiner who started and ended without asking anything still
    // produced a session, and the portal should hear about it rather than
    // have a gap it cannot explain.
    session('s1')
    expect(buildUpload(db, 's1', DEVICE)?.words).toEqual([])
  })
})

describe('what is still waiting', () => {
  it('lists finished, unsent sessions oldest first', () => {
    session('newer', { startedAt: '2026-11-11T11:00:00.000Z' })
    session('older', { startedAt: '2026-11-11T08:00:00.000Z' })
    expect(pendingUploads(db)).toEqual(['older', 'newer'])
  })

  it('leaves out sessions already sent', () => {
    session('sent', { uploaded: '2026-11-11T09:20:00.000Z' })
    session('waiting')
    expect(pendingUploads(db)).toEqual(['waiting'])
  })

  it('leaves out a session still running', () => {
    session('running', { ended: null })
    expect(pendingUploads(db)).toEqual([])
  })

  it('is bounded', () => {
    for (let n = 0; n < 30; n += 1) session(`s${n}`)
    expect(pendingUploads(db, 5)).toHaveLength(5)
  })
})

describe('how an upload stands', () => {
  it('reports a session that has not been sent', () => {
    session('s1')
    expect(uploadState(db, 's1')).toEqual({ uploaded: false, attempts: 0, lastError: null })
  })

  it('reports one that has', () => {
    session('s1', { uploaded: '2026-11-11T09:20:00.000Z' })
    expect(uploadState(db, 's1')?.uploaded).toBe(true)
  })

  it('reports the attempts and the last reason', () => {
    // Shown after the first failure, so an examiner can see it is being
    // retried rather than ignored.
    session('s1')
    db.prepare(
      `UPDATE sessions SET upload_attempts = 3, last_error = 'offline' WHERE id = 's1'`,
    ).run()
    expect(uploadState(db, 's1')).toMatchObject({ attempts: 3, lastError: 'offline' })
  })

  it('is null for a session that is not there', () => {
    expect(uploadState(db, 'nobody')).toBeNull()
  })
})
