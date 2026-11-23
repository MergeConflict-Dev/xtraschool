import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeDatabase, openDatabase, type Database } from './db'
import { listWords, PAGE_SIZE } from './words'

/**
 * The word-list query (EX-006).
 *
 * The parts worth testing are the ones a screen cannot show you went wrong:
 * a scope filter that drops the shared words, a search that treats a typed
 * `%` as a wildcard, and a page number past the end that comes back empty
 * and reads as "no matches".
 */

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-words-'))
  db = openDatabase({ file: join(dir, 'examiner.db') })
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

let seq = 0

function add(
  word: string,
  options: { level?: 1 | 2; scope?: string; meaning?: string | null; deleted?: boolean } = {},
): string {
  seq += 1
  const id = `w-${seq}`
  db.prepare(
    `INSERT INTO words (id, level, scope, word, meaning, version, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '2026-11-11T00:00:00.000Z')`,
  ).run(
    id,
    options.level ?? 1,
    options.scope ?? 'state',
    word,
    options.meaning === undefined ? `${word} means something` : options.meaning,
    seq,
    options.deleted ? '2026-11-11T00:00:00.000Z' : null,
  )
  return id
}

const query = (overrides: Partial<Parameters<typeof listWords>[1]> = {}) =>
  listWords(db, { q: '', level: 'all', scope: 'all', page: 1, ...overrides })

describe('listing words', () => {
  it('is empty on a database that has never synced', () => {
    expect(query()).toMatchObject({ rows: [], total: 0, page: 1 })
  })

  it('sorts alphabetically, ignoring case', () => {
    add('zebra')
    add('Apple')
    add('mango')
    expect(query().rows.map((r) => r.word)).toEqual(['Apple', 'mango', 'zebra'])
  })

  it('leaves out withdrawn words', () => {
    add('kept')
    add('withdrawn', { deleted: true })
    expect(query().rows.map((r) => r.word)).toEqual(['kept'])
  })

  describe('search', () => {
    it('matches the word', () => {
      add('magnificent')
      add('bicycle')
      expect(query({ q: 'magnif' }).rows.map((r) => r.word)).toEqual(['magnificent'])
    })

    it('matches the meaning too', () => {
      add('bicycle', { meaning: 'A vehicle with two wheels.' })
      add('atlas', { meaning: 'A book of maps.' })
      expect(query({ q: 'wheels' }).rows.map((r) => r.word)).toEqual(['bicycle'])
    })

    it('ignores case', () => {
      add('Magnificent')
      expect(query({ q: 'MAGNIF' }).rows).toHaveLength(1)
    })

    it('does not treat a typed percent sign as a wildcard', () => {
      // Without escaping this matches every row, and the search box lies.
      add('atlas')
      expect(query({ q: '%' }).rows).toEqual([])
    })

    it('does not treat an underscore as any character', () => {
      add('atlas')
      expect(query({ q: 'a_las' }).rows).toEqual([])
    })

    it('ignores surrounding whitespace', () => {
      add('atlas')
      expect(query({ q: '  atlas  ' }).rows).toHaveLength(1)
    })
  })

  describe('filters', () => {
    it('filters by level', () => {
      add('one', { level: 1 })
      add('two', { level: 2 })
      expect(query({ level: 2 }).rows.map((r) => r.word)).toEqual(['two'])
    })

    it('includes shared words when a scope is chosen', () => {
      // The rule the exam pool and the portal both use. Equality here would
      // hide every shared word from the screen used to check the national
      // list is complete.
      add('shared', { scope: 'both' })
      add('national', { scope: 'national' })
      add('statewide', { scope: 'state' })
      expect(
        query({ scope: 'national' })
          .rows.map((r) => r.word)
          .sort(),
      ).toEqual(['national', 'shared'])
    })

    it('treats scope all as no filter', () => {
      // 'all' is this screen's own "show everything". It is not a scope a
      // word can have -- it took over the job the old 'both' setting did.
      add('shared', { scope: 'both' })
      add('national', { scope: 'national' })
      add('statewide', { scope: 'state' })
      expect(query({ scope: 'all' }).rows).toHaveLength(3)
    })

    it('combines a search with a filter', () => {
      add('bicycle', { scope: 'state' })
      add('bicycles', { scope: 'national' })
      expect(query({ q: 'bicycle', scope: 'state' }).rows.map((r) => r.word)).toEqual(['bicycle'])
    })
  })

  describe('paging', () => {
    it('returns at most one page', () => {
      for (let n = 0; n < PAGE_SIZE + 4; n += 1) add(`word${String(n).padStart(3, '0')}`)
      const first = query()
      expect(first.rows).toHaveLength(PAGE_SIZE)
      expect(first.total).toBe(PAGE_SIZE + 4)
    })

    it('walks every word exactly once', () => {
      for (let n = 0; n < PAGE_SIZE * 2 + 3; n += 1) add(`word${String(n).padStart(3, '0')}`)
      const seen = [
        ...query({ page: 1 }).rows,
        ...query({ page: 2 }).rows,
        ...query({ page: 3 }).rows,
      ].map((r) => r.id)
      expect(new Set(seen).size).toBe(PAGE_SIZE * 2 + 3)
    })

    it('clamps a page past the end to the last one', () => {
      // Otherwise a filter that shortens the list leaves the table empty and
      // reading as "no matches" for a search that has plenty.
      add('only')
      expect(query({ page: 99 })).toMatchObject({ page: 1, total: 1 })
      expect(query({ page: 99 }).rows).toHaveLength(1)
    })

    it('clamps a nonsense page rather than failing', () => {
      add('only')
      expect(query({ page: 0 }).page).toBe(1)
      expect(query({ page: -5 }).page).toBe(1)
    })

    it('counts the whole match, not the page', () => {
      for (let n = 0; n < PAGE_SIZE + 2; n += 1) add(`word${String(n).padStart(3, '0')}`)
      expect(query().total).toBe(PAGE_SIZE + 2)
    })
  })

  describe('audio', () => {
    it('reports a word the portal has no recording for', () => {
      add('atlas')
      expect(query().rows[0]).toMatchObject({ hasAudio: false, cached: false })
    })

    it('reports a recording that has not been downloaded', () => {
      // The case that matters: the word will fall back to the synthesised
      // voice, and the examiner should be able to see that before the room
      // fills up.
      const id = add('atlas')
      db.prepare(`UPDATE words SET audio_url = ?, audio_sha256 = ? WHERE id = ?`).run(
        'https://p/a.mp3',
        'a'.repeat(64),
        id,
      )
      expect(query().rows[0]).toMatchObject({ hasAudio: true, cached: false })
    })

    it('reports a recording that is on this computer', () => {
      const id = add('atlas')
      db.prepare(`UPDATE words SET audio_url = ?, audio_sha256 = ? WHERE id = ?`).run(
        'https://p/a.mp3',
        'a'.repeat(64),
        id,
      )
      db.prepare(
        `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
       VALUES (?,'indian',?,?,?,?)`,
      ).run(id, 'a.mp3', 10, 'a'.repeat(64), '2026-11-11T00:00:00.000Z')
      expect(query().rows[0]).toMatchObject({ hasAudio: true, cached: true })
    })
  })
})
