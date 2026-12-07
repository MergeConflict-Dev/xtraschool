import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEFAULT_WORDS_PER_LEVEL, type Scope } from '../../shared/exam'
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

    // 'charlie' is scoped 'both' and appears in each, which is the point:
    // an examiner can no longer choose that scope, but words imported
    // before the contest split still carry it and must still be drawn.
    expect(loadPool(db, 'national', [5])[1].map((w) => w.word)).toEqual([
      'alpha',
      'charlie',
      'golf',
    ])
    expect(loadPool(db, 'state', [5])[1].map((w) => w.word)).toEqual(['bravo', 'charlie'])
  })

  it('leaves out a word the portal withdrew', () => {
    const db = open()
    db.prepare(`UPDATE words SET deleted_at = '2026-11-08T11:00:00Z' WHERE word = 'alpha'`).run()

    expect(loadPool(db, 'national', [5])[1].map((w) => w.word)).toEqual(['charlie', 'golf'])
  })

  it('counts every scope and level in one pass', () => {
    expect(poolCounts(open())).toEqual({
      national: { 1: 3, 2: 2 },
      state: { 1: 2, 2: 2 },
      // Every word once. Lower than national + state, because the
      // 'both'-scoped ones are counted towards each of those and only once
      // here -- which is why this is a separate number and not a sum.
      all: { 1: 4, 2: 3 },
      // No fixture word carries an audio_url, and none is a reading-round
      // word, so every one of the seven would fall back to the synthesiser.
      silent: 7,
    })
  })

  it('does not count a reading-round word as missing its audio', () => {
    // The national first round plays nothing -- the student reads a
    // transcription -- so a word with no recording there is not a word
    // that will surprise anybody mid-session.
    const db = open()
    db.prepare(`UPDATE words SET phonetic = 'alfa' WHERE word = 'alpha' AND level = 1`).run()

    expect(poolCounts(db).silent).toBe(6)
  })

  it('counts a recorded word as ready', () => {
    const db = open()
    db.prepare(`UPDATE words SET audio_url = 'https://words/alpha.mp3' WHERE word = 'alpha'`).run()

    expect(poolCounts(db).silent).toBe(6)
  })

  it('narrows the counts to the classes asked for', () => {
    // Every fixture word is Class 5, so 9-12 holds none of them -- which is
    // what the setup screen shows when a class has not been filled in yet.
    const db = open()

    expect(poolCounts(db, [9, 10, 11, 12]).all).toEqual({ 1: 0, 2: 0 })
    expect(poolCounts(db, [5]).all).toEqual({ 1: 4, 2: 3 })
  })

  it('draws from every class in a merged choice', () => {
    // Classes 9-12 are offered as one entry, so the pool has to be their
    // union. Asked for singly this returns one word; asked for together,
    // both.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
       VALUES (8, 1, 9, 'state', 'hotel', 'x', 1, '2026-11-08T10:00:00Z'),
              (9, 1, 12, 'state', 'india', 'x', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    expect(loadPool(db, 'state', [9])[1].map((w) => w.word)).toEqual(['hotel'])
    expect(loadPool(db, 'state', [9, 10, 11, 12])[1].map((w) => w.word)).toEqual(['hotel', 'india'])
  })

  it('counts a merged choice as the pool it will draw from', () => {
    // The chip under Round 1 says "N words for Classes 9-12", and the
    // examiner reads it as how many the round can ask. Counting rows said
    // 1,060 in production where the round could only ask 265.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
       VALUES (20, 1, 9,  'state', 'mike', 'x', 1, '2026-11-08T10:00:00Z'),
              (21, 1, 10, 'state', 'mike', 'x', 1, '2026-11-08T10:00:00Z'),
              (22, 1, 11, 'state', 'mike', 'x', 1, '2026-11-08T10:00:00Z'),
              (23, 1, 12, 'state', 'mike', 'x', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    expect(poolCounts(db, [9, 10, 11, 12]).state[1]).toBe(1)
    expect(loadPool(db, 'state', [9, 10, 11, 12])[1]).toHaveLength(1)
  })

  it('counts every entry when no class is named', () => {
    // No class means the whole library, not a pool. Classes 3 and 9 are
    // different contests that happen to share a spelling, so collapsing
    // them would make the home screen's "words on this computer" count
    // something nobody stores.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
       VALUES (24, 1, 3, 'state', 'november', 'x', 1, '2026-11-08T10:00:00Z'),
              (25, 1, 9, 'state', 'november', 'x', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    const before = poolCounts(db, [3]).state[1] + poolCounts(db, [9]).state[1]
    expect(before).toBe(2)
    expect(poolCounts(db).state[1]).toBe(poolCounts(db, null).state[1])
    expect(poolCounts(db).state[1]).toBeGreaterThanOrEqual(2)
  })

  it('holds a word once however many classes carry it', () => {
    // The portal keeps a row per class, and in production every State
    // Round 1 word exists in all four of 9-12. Left as four entries the
    // pool would offer the same word four times, and `#draw` marks a word
    // used by its id -- so a child could be asked it twice in one round.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
       VALUES (10, 1, 9,  'state', 'juliet', 'x', 1, '2026-11-08T10:00:00Z'),
              (11, 1, 10, 'state', 'juliet', 'x', 1, '2026-11-08T10:00:00Z'),
              (12, 1, 11, 'state', 'juliet', 'x', 1, '2026-11-08T10:00:00Z'),
              (13, 1, 12, 'state', 'juliet', 'x', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    expect(loadPool(db, 'state', [9, 10, 11, 12])[1].map((w) => w.word)).toEqual(['juliet'])
  })

  it('keeps the recorded row of a word the classes disagree about', () => {
    // Whichever row survives is the one the session will try to play, so a
    // silent row must not win over one that has a recording: the examiner
    // would get Piper reading a word the portal already has a voice for.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, audio_url, version, updated_at)
       VALUES (14, 1, 9,  'state', 'kilo', 'x', NULL, 1, '2026-11-08T10:00:00Z'),
              (15, 1, 10, 'state', 'kilo', 'x', 'https://words/kilo.mp3', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    const drawn = loadPool(db, 'state', [9, 10, 11, 12])[1].filter((w) => w.word === 'kilo')
    expect(drawn.map((w) => w.id)).toEqual(['15'])
  })

  it('keeps a word that exists at both levels in both pools', () => {
    // The dedupe is per level. The same word asked at Round 1 and Round 2 is
    // two different questions -- spell it, and spell it knowing the meaning.
    const db = open()
    db.prepare(
      `INSERT INTO words (id, level, class_number, scope, word, meaning, version, updated_at)
       VALUES (16, 1, 9, 'state', 'lima', 'x', 1, '2026-11-08T10:00:00Z'),
              (17, 2, 9, 'state', 'lima', 'x', 1, '2026-11-08T10:00:00Z')`,
    ).run()

    const pool = loadPool(db, 'state', [9, 10, 11, 12])
    expect(pool[1].map((w) => w.word)).toContain('lima')
    expect(pool[2].map((w) => w.word)).toContain('lima')
  })

  it('counts nothing when there are no words', () => {
    const db = openDatabase({ file: join(dir, 'empty.db') })
    opened.push(db)
    expect(poolCounts(db)).toEqual({
      national: { 1: 0, 2: 0 },
      state: { 1: 0, 2: 0 },
      all: { 1: 0, 2: 0 },
      silent: 0,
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

  it('runs Round 1 at the competition’s ten, whatever it is handed', () => {
    // This is where the rule lives now. The setup screen no longer offers
    // a length, but these channels are reachable by anything in the
    // renderer, so a caller sending one must not be able to set the number
    // that decides when the contest changes round.
    const db = open()
    const exam = new ExamService(db)
    const started = exam.start({
      scope: 'national',
      startLevel: 1,
      classChoice: '5',
      wordsPerLevel: 99,
    } as never)

    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.value.wordsPerLevel).toBe(DEFAULT_WORDS_PER_LEVEL)
    expect(DEFAULT_WORDS_PER_LEVEL).toBe(10)
  })

  it('writes the session before the first word', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })

    expect(sessionRow(db)).toMatchObject({ scope: 'national', started_level: 1, ended_at: null })
    expect(rows(db)).toHaveLength(0)
  })

  it('writes each word as it is played, not when the session ends', () => {
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })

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
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })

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
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })

    exam.play()
    exam.play()
    exam.next()
    exam.play()
    exam.advanceLevel()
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
    const started = exam.start({
      scope: 'national',
      startLevel: 1,
      classChoice: '5',
    })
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
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })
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
    const started = exam.start({
      scope: 'national',
      startLevel: 1,
      classChoice: '5',
    })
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

    const result = new ExamService(db).start({
      scope: 'national',
      startLevel: 2,
      classChoice: '5',
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'no_words' } })
    if (result.ok) return
    expect(result.error.message).toContain('Round 2')
  })

  it('refuses to run two sessions at once', () => {
    const exam = new ExamService(open())
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })

    expect(exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })).toMatchObject({
      ok: false,
      error: { code: 'already_running' },
    })
  })

  it('starts the next student once the last one is done', () => {
    // "Next student (same settings)" on the summary screen.
    const db = open()
    const exam = new ExamService(db)
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })
    exam.play()
    exam.end()

    expect(exam.start({ scope: 'national', startLevel: 1, classChoice: '5' }).ok).toBe(true)
    expect(db.prepare(`SELECT count(*) n FROM sessions`).get()).toEqual({ n: 2 })
    // A fresh session draws from the whole pool again: no repeats is a rule
    // within a session, not across the evening. Three national Level 1
    // words, one of them already on the stage, so two are left.
    expect(exam.current()?.remaining[1]).toBe(2)
  })

  it('has nothing to do before a session starts', () => {
    const exam = new ExamService(open())
    expect(exam.current()).toBeNull()
    expect(exam.play()).toMatchObject({ ok: false, error: { code: 'no_session' } })
    expect(exam.end()).toMatchObject({ ok: false, error: { code: 'no_session' } })
  })

  it('stops offering a finished session as the current one', () => {
    const exam = new ExamService(open())
    exam.start({ scope: 'national', startLevel: 1, classChoice: '5' })
    exam.play()
    exam.end()

    expect(exam.current()).toBeNull()
    expect(exam.next()).toMatchObject({ ok: false, error: { code: 'no_session' } })
    // The summary is still there to render.
    expect(exam.summary()).toMatchObject({ ok: true })
  })
})
