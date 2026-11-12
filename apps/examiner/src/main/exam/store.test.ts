import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Scope } from '../../shared/exam'
import { openDatabase } from '../db'
import { ExamService } from './index'
import { loadPool, poolCounts } from './pool'

/**
 * The engine against a real database.
 *
 * session.test.ts fakes the recorder, which is right for testing the rules
 * and wrong for testing whether any of this reaches the disk. The SQL, the
 * scope filter and the write-as-you-go promise are only exercised here --
 * and that promise is the one EX-012 relies on, because a session that ends
 * with a flat battery is the session nobody can re-run.
 */

let dir: string
let opened: Database.Database[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-examiner-exam-'))
  opened = []
})

afterEach(() => {
  // Windows will not unlink an open file; see db.test.ts.
  for (const db of opened) {
    if (db.open) db.close()
  }
  rmSync(dir, { recursive: true, force: true })
})

const WORDS: [number, string, number, string][] = [
  [1, 'alpha', 1, 'national'],
  [2, 'bravo', 1, 'state'],
  [3, 'charlie', 1, 'both'],
  [4, 'delta', 2, 'national'],
  [5, 'echo', 2, 'both'],
  [6, 'foxtrot', 2, 'state'],
  [7, 'golf', 1, 'national'],
]

function open() {
  const db = openDatabase({ file: join(dir, 'examiner.db') })
  opened.push(db)

  // Every fixture word is Class 5, so these tests keep asserting about
  // level and scope. The class filter has its own tests below.
  const insert = db.prepare(
    `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
     VALUES (?, ?, 5, ?, ?, ?, 1, '2026-11-08T10:00:00Z')`,
  )
  for (const [id, word, level, scope] of WORDS) {
    insert.run(id, level, scope, word, `${word} means something`)
  }
  return db
}

describe('the pool', () => {
  it('reads only the level and scope asked for', () => {
    const db = open()

    expect(loadPool(db, 'national', 5)[1].map((w) => w.word)).toEqual(['alpha', 'charlie', 'golf'])
    expect(loadPool(db, 'state', 5)[1].map((w) => w.word)).toEqual(['bravo', 'charlie'])
    // 'both' as a setting means no filter at all, which is not the same as
    // 'both' as a word's scope.
    expect(loadPool(db, 'both', 5)[1]).toHaveLength(4)
    expect(loadPool(db, 'both', 5)[2]).toHaveLength(3)
  })

  it('leaves out a word the portal withdrew', () => {
    const db = open()
    db.prepare(`UPDATE words SET deleted_at = '2026-11-08T11:00:00Z' WHERE word = 'alpha'`).run()

    expect(loadPool(db, 'national', 5)[1].map((w) => w.word)).toEqual(['charlie', 'golf'])
  })

  it('counts every scope and level in one pass', () => {
    expect(poolCounts(open())).toEqual({
      national: { 1: 3, 2: 2 },
      state: { 1: 2, 2: 2 },
      both: { 1: 4, 2: 3 },
    })
  })

  it('counts nothing when there are no words', () => {
    const db = openDatabase({ file: join(dir, 'empty.db') })
    opened.push(db)
    expect(poolCounts(db)).toEqual({
      national: { 1: 0, 2: 0 },
      state: { 1: 0, 2: 0 },
      both: { 1: 0, 2: 0 },
    })
  })
})

describe('a session on disk', () => {
  const rows = (db: Database.Database) =>
    db.prepare(`SELECT seq, word_id, level, word, plays FROM session_words ORDER BY seq`).all() as {
      seq: number
      word_id: number
      level: number
      word: string
      plays: number
    }[]

  const sessionRow = (db: Database.Database) =>
    db.prepare(`SELECT * FROM sessions`).get() as
      | {
          id: string
          scope: Scope
          started_level: number
          started_at: string
          ended_at: string | null
        }
      | undefined

  it('writes the session before the first word', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })

    expect(sessionRow(db)).toMatchObject({ scope: 'both', started_level: 1, ended_at: null })
    expect(rows(db)).toHaveLength(0)
  })

  it('writes each word as it is played, not when the session ends', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })

    exam.play()
    expect(rows(db)).toHaveLength(1)
    expect(rows(db)[0]).toMatchObject({ seq: 1, plays: 1 })

    exam.play()
    expect(rows(db)[0]?.plays).toBe(2)

    exam.next()
    exam.play()
    expect(rows(db)).toHaveLength(2)
    // Still running. Everything asked so far is already durable.
    expect(sessionRow(db)?.ended_at).toBeNull()
  })

  it('writes nothing for a word the student never heard', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })

    exam.next()
    exam.next()
    expect(rows(db)).toHaveLength(0)

    exam.play()
    expect(rows(db)).toHaveLength(1)
    // The sequence numbers belong to words that were actually asked, so the
    // first one written is 1 even though two words came and went before it.
    expect(rows(db)[0]?.seq).toBe(1)
  })

  it('agrees with the summary it hands back', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })

    exam.play()
    exam.play()
    exam.next()
    exam.play()
    exam.switchLevel()
    exam.play()

    const ended = exam.end()
    expect(ended.ok).toBe(true)
    if (!ended.ok) return

    expect(ended.value.counts).toEqual({ level1: 2, level2: 1, total: 3, replays: 1 })
    expect(sessionRow(db)?.ended_at).toBe(ended.value.endedAt)

    const onDisk = rows(db)
    expect(onDisk).toHaveLength(ended.value.counts.total)
    expect(onDisk.map((r) => r.word)).toEqual([
      ...ended.value.asked[1].map((w) => w.word),
      ...ended.value.asked[2].map((w) => w.word),
    ])
    expect(onDisk.reduce((total, r) => total + Math.max(0, r.plays - 1), 0)).toBe(
      ended.value.counts.replays,
    )
  })

  it('denormalises the word, so editing it later does not rewrite history', () => {
    const db = open()
    const exam = new ExamService(db)
    const started = exam.start({ scope: 'national', startLevel: 1, classNumber: 5 })
    expect(started.ok).toBe(true)
    if (!started.ok) return

    exam.play()
    const asked = started.value.current?.word

    db.prepare(`UPDATE words SET word = 'rewritten' WHERE id = ?`).run(
      started.value.current?.wordId,
    )

    expect(rows(db)[0]?.word).toBe(asked)
  })

  it('shows up in the pending-upload count the moment it ends', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })
    exam.play()

    const pending = () =>
      (
        db
          .prepare(
            `SELECT count(*) n FROM sessions WHERE ended_at IS NOT NULL AND uploaded_at IS NULL`,
          )
          .get() as { n: number }
      ).n

    expect(pending()).toBe(0)
    exam.end()
    expect(pending()).toBe(1)
  })

  it('cascades the asked words away if the session row ever goes', () => {
    // Not something the app does, but the schema promises it and a promise
    // nobody checks is a comment.
    const db = open()
    const exam = new ExamService(db)
    const started = exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    exam.play()

    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(started.value.id)
    expect(rows(db)).toHaveLength(0)
  })
})

describe('the service', () => {
  it('refuses a level with no words and says which', () => {
    const db = openDatabase({ file: join(dir, 'empty.db') })
    opened.push(db)

    const result = new ExamService(db).start({ scope: 'both', startLevel: 2, classNumber: 5 })
    expect(result).toMatchObject({ ok: false, error: { code: 'no_words' } })
    if (result.ok) return
    expect(result.error.message).toContain('Level 2')
  })

  it('refuses to run two sessions at once', () => {
    const exam = new ExamService(open())
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })

    expect(exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })).toMatchObject({
      ok: false,
      error: { code: 'already_running' },
    })
  })

  it('starts the next student once the last one is done', () => {
    // "Next student (same settings)" on the summary screen.
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })
    exam.play()
    exam.end()

    expect(exam.start({ scope: 'both', startLevel: 1, classNumber: 5 }).ok).toBe(true)
    expect(db.prepare(`SELECT count(*) n FROM sessions`).get()).toEqual({ n: 2 })
    // A fresh session draws from the whole pool again: no repeats is a rule
    // within a session, not across the evening.
    expect(exam.current()?.remaining[1]).toBe(3)
  })

  it('has nothing to do before a session starts', () => {
    const exam = new ExamService(open())
    expect(exam.current()).toBeNull()
    expect(exam.play()).toMatchObject({ ok: false, error: { code: 'no_session' } })
    expect(exam.end()).toMatchObject({ ok: false, error: { code: 'no_session' } })
  })

  it('stops offering a finished session as the current one', () => {
    const exam = new ExamService(open())
    exam.start({ scope: 'both', startLevel: 1, classNumber: 5 })
    exam.play()
    exam.end()

    expect(exam.current()).toBeNull()
    expect(exam.next()).toMatchObject({ ok: false, error: { code: 'no_session' } })
    // The summary is still there to render.
    expect(exam.summary()).toMatchObject({ ok: true })
  })
})
