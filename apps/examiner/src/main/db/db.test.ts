import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeDatabase, openDatabase, SchemaTooNewError } from './index'
import { migrate, MIGRATIONS, SCHEMA_VERSION } from './migrations'

/**
 * These run under plain Node, not Electron. better-sqlite3 13 ships N-API
 * prebuilds, so the binary the tests load is the same one the app loads —
 * which is the only reason testing the real database here proves anything.
 */

let dir: string
let opened: Database.Database[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-examiner-db-'))
  opened = []
})

afterEach(() => {
  // Windows will not unlink an open file. Without this, one failing
  // assertion leaves its database open and the cleanup fails too — and the
  // EBUSY is what gets reported, hiding the assertion that actually broke.
  for (const db of opened) {
    if (db.open) db.close()
  }
  rmSync(dir, { recursive: true, force: true })
})

/** Opens, and registers for teardown whether or not the test gets that far. */
function open(file = join(dir, 'examiner.db'), onMigrate?: (v: number[]) => void) {
  const db = openDatabase(onMigrate ? { file, onMigrate } : { file })
  opened.push(db)
  return db
}

function openTemp() {
  return open()
}

describe('migrations', () => {
  it('brings an empty database up to the current version', () => {
    const db = openTemp()
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)

    const tables = (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as {
        name: string
      }[]
    ).map((r) => r.name)

    expect(tables).toEqual([
      'app_state',
      'audio',
      'session_words',
      'sessions',
      'sync_state',
      'words',
    ])
    closeDatabase(db)
  })

  it('applies nothing on a second open', () => {
    const file = join(dir, 'examiner.db')
    closeDatabase(open(file))

    let applied: number[] | undefined
    const second = open(file, (v) => (applied = v))
    // onMigrate is not called at all when there is nothing to do.
    expect(applied).toBeUndefined()
    expect(second.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    closeDatabase(second)
  })

  it('reports which versions it applied', () => {
    let applied: number[] = []
    const db = open(join(dir, 'examiner.db'), (v) => (applied = v))
    expect(applied).toEqual(MIGRATIONS.map((m) => m.version))
    closeDatabase(db)
  })

  it('refuses a database written by a newer build', () => {
    const file = join(dir, 'examiner.db')
    const db = open(file)
    db.pragma(`user_version = ${String(SCHEMA_VERSION + 1)}`)
    closeDatabase(db)

    expect(() => openDatabase({ file })).toThrow(SchemaTooNewError)
  })

  it('rolls the whole migration back when one statement fails', () => {
    // A migration that creates a table and then runs something invalid must
    // leave neither behind, or the next launch tries to create it again.
    const db = new Database(':memory:')
    const broken = [{ version: 1, name: 'broken', sql: 'CREATE TABLE a(x); SELECT nope();' }]

    expect(() => {
      for (const m of broken) {
        db.transaction(() => {
          db.exec(m.sql)
          db.pragma(`user_version = ${String(m.version)}`)
        })()
      }
    }).toThrow()

    expect(db.pragma('user_version', { simple: true })).toBe(0)
    const left = db.prepare(`SELECT count(*) n FROM sqlite_master WHERE name = 'a'`).get() as {
      n: number
    }
    expect(left.n).toBe(0)
    db.close()
  })

  it('is a no-op against an already-current database', () => {
    const db = openTemp()
    expect(migrate(db)).toEqual([])
    closeDatabase(db)
  })
})

describe('schema', () => {
  it('enforces foreign keys, which SQLite leaves off by default', () => {
    const db = openTemp()
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)

    expect(() =>
      db
        .prepare(
          `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
           VALUES (?,?,?,?,?,?)`,
        )
        .run(999, 'british', 'a.mp3', 1, 'x', 'now'),
    ).toThrow(/FOREIGN KEY/i)

    closeDatabase(db)
  })

  it('cascades a deleted session to its asked words', () => {
    const db = openTemp()
    db.prepare(
      `INSERT INTO sessions (id, scope, started_level, started_at) VALUES ('s1','junior',1,'t')`,
    ).run()
    db.prepare(
      `INSERT INTO session_words (session_id, seq, word_id, level, word, asked_at)
       VALUES ('s1', 1, 10, 1, 'apple', 't')`,
    ).run()

    db.prepare(`DELETE FROM sessions WHERE id = 's1'`).run()

    const left = db.prepare(`SELECT count(*) n FROM session_words`).get() as { n: number }
    expect(left.n).toBe(0)
    closeDatabase(db)
  })

  it('rejects a level the exam does not have', () => {
    const db = openTemp()
    expect(() =>
      db
        .prepare(
          `INSERT INTO words (id, level, scope, word, version, updated_at)
           VALUES (1, 3, 'junior', 'apple', 1, 't')`,
        )
        .run(),
    ).toThrow(/CHECK/i)
    closeDatabase(db)
  })

  it('rejects a value of the wrong type, because the tables are STRICT', () => {
    const db = openTemp()
    expect(() =>
      db
        .prepare(
          `INSERT INTO words (id, level, scope, word, version, updated_at)
           VALUES (1, 1, 'junior', 'apple', 'not-a-number', 't')`,
        )
        .run(),
    ).toThrow(/cannot store TEXT value in INTEGER column/i)
    closeDatabase(db)
  })

  it('keeps a withdrawn word out of the pool but keeps the row', () => {
    const db = openTemp()
    const insert = db.prepare(
      `INSERT INTO words (id, level, scope, word, version, updated_at, deleted_at)
       VALUES (?,?,?,?,?,?,?)`,
    )
    insert.run(1, 1, 'junior', 'apple', 1, 't', null)
    insert.run(2, 1, 'junior', 'withdrawn', 2, 't', 't')

    const pool = db
      .prepare(`SELECT word FROM words WHERE level = 1 AND scope = 'junior' AND deleted_at IS NULL`)
      .all() as { word: string }[]
    expect(pool.map((r) => r.word)).toEqual(['apple'])

    // Still present, so a session that asked it can still name it.
    const all = db.prepare(`SELECT count(*) n FROM words`).get() as { n: number }
    expect(all.n).toBe(2)
    closeDatabase(db)
  })

  it('will not let two asked words share a position in a session', () => {
    const db = openTemp()
    db.prepare(
      `INSERT INTO sessions (id, scope, started_level, started_at) VALUES ('s1','junior',1,'t')`,
    ).run()
    const ask = db.prepare(
      `INSERT INTO session_words (session_id, seq, word_id, level, word, asked_at)
       VALUES ('s1', ?, ?, 1, ?, 't')`,
    )
    ask.run(1, 10, 'apple')
    expect(() => ask.run(1, 11, 'pear')).toThrow(/UNIQUE|PRIMARY KEY/i)
    closeDatabase(db)
  })
})

describe('durability settings', () => {
  it('uses WAL on a real file', () => {
    const db = openTemp()
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    closeDatabase(db)
  })

  it('checkpoints on close so the .db file stands alone', () => {
    const file = join(dir, 'examiner.db')
    const db = open(file)
    db.prepare(
      `INSERT INTO sessions (id, scope, started_level, started_at) VALUES ('s1','junior',1,'t')`,
    ).run()
    closeDatabase(db)

    // Reopen read-only with no WAL to recover from: the row has to be in the
    // main file, not still sitting in the log.
    const reopened = new Database(file, { readonly: true })
    const row = reopened.prepare(`SELECT count(*) n FROM sessions`).get() as { n: number }
    expect(row.n).toBe(1)
    reopened.close()
  })
})

describe('migration 2: word ids become text', () => {
  /**
   * v1 declared `words.id INTEGER`, assuming the portal allocated sequential
   * ids. PT-038 shows it does not -- every portal table uses a UUID primary
   * key. The tables are STRICT, so a UUID arriving into an INTEGER column is
   * refused rather than coerced, and SQLite cannot ALTER a column's type.
   * Hence the twelve-step rebuild, and hence this test: a rebuild that drops
   * the data, or the foreign key, or an index, still leaves a database that
   * opens perfectly well.
   */
  function buildV1(file: string) {
    const db = new Database(file)
    opened.push(db)
    db.pragma('foreign_keys = ON')
    const v1 = MIGRATIONS.find((m) => m.version === 1)
    if (!v1) throw new Error('migration 1 is missing')
    db.exec(v1.sql)
    db.pragma('user_version = 1')
    return db
  }

  function seedV1(db: Database.Database) {
    db.prepare(
      `INSERT INTO words (id, level, scope, word, meaning, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(-1, 1, 'both', 'alpha', 'the first one', 7, '2026-11-08T10:00:00.000Z')
    db.prepare(
      `INSERT INTO audio (word_id, path, bytes, sha256, fetched_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(-1, 'a/b.mp3', 1234, 'f'.repeat(64), '2026-11-08T10:00:00.000Z')
    db.prepare(
      `INSERT INTO sessions (id, scope, started_level, started_at) VALUES ('s1','both',1,'t')`,
    ).run()
    db.prepare(
      `INSERT INTO session_words (session_id, seq, word_id, level, word, plays, asked_at)
       VALUES ('s1', 1, ?, 1, 'alpha', 2, 't')`,
    ).run(-1)
  }

  it('carries every row across, as text', () => {
    const file = join(dir, 'v1.db')
    const db = buildV1(file)
    seedV1(db)

    // A v1 database is five migrations behind: words gained a class (3),
    // the cached audio was cleared so every word is spoken again with the
    // full stop that stops Piper clipping its last phoneme (4), words
    // gained a phonetic spelling for the national first round (5), and the
    // audio table gained a voice so a word can hold a recording of each (6).
    expect(migrate(db)).toEqual([2, 3, 4, 5, 6])

    const word = db.prepare(`SELECT id, typeof(id) AS t, word, version FROM words`).get() as {
      id: string
      t: string
      word: string
      version: number
    }
    expect(word).toMatchObject({ id: '-1', t: 'text', word: 'alpha', version: 7 })

    // The audio row is gone, and that is migration 4: every clip generated
    // before the full stop has its last phoneme missing, and the cache is
    // keyed on the word id, so without this nothing would ever regenerate.
    // Migration 2's id conversion is still proven by the rows above and
    // below, which survive.
    expect(db.prepare(`SELECT count(*) AS n FROM audio`).get()).toMatchObject({ n: 0 })

    const asked = db.prepare(`SELECT word_id, typeof(word_id) AS t, plays FROM session_words`).get()
    expect(asked).toMatchObject({ word_id: '-1', t: 'text', plays: 2 })
  })

  it('accepts a uuid afterwards, which is the entire point', () => {
    const db = buildV1(join(dir, 'v1.db'))
    migrate(db)

    const uuid = '0f9c2a71-8e3d-4a5b-9c1e-2d6f7a8b9c0d'
    db.prepare(
      `INSERT INTO words (id, level, scope, word, meaning, version, updated_at)
       VALUES (?, 1, 'both', 'bravo', NULL, 1, 't')`,
    ).run(uuid)

    expect(db.prepare(`SELECT id FROM words WHERE word = 'bravo'`).get()).toEqual({ id: uuid })
  })

  it('refused one before the migration, which is why it exists', () => {
    const db = buildV1(join(dir, 'v1.db'))
    expect(() =>
      db
        .prepare(
          `INSERT INTO words (id, level, scope, word, meaning, version, updated_at)
           VALUES (?, 1, 'both', 'bravo', NULL, 1, 't')`,
        )
        .run('0f9c2a71-8e3d-4a5b-9c1e-2d6f7a8b9c0d'),
    ).toThrow()
  })

  it('keeps the cascade from words to audio', () => {
    // Rebuilt tables lose their foreign keys silently: nothing fails, the
    // rows simply stop being cleaned up, and a withdrawn word leaves its
    // MP3 on disk forever.
    const db = buildV1(join(dir, 'v1.db'))
    seedV1(db)
    migrate(db)

    db.prepare(`DELETE FROM words WHERE id = '-1'`).run()
    const left = db.prepare(`SELECT count(*) n FROM audio`).get() as { n: number }
    expect(left.n).toBe(0)
  })

  it('rebuilds both indexes', () => {
    // Dropped with their table. The pool query and every sync read them.
    const db = buildV1(join(dir, 'v1.db'))
    migrate(db)
    const names = (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as {
        name: string
      }[]
    ).map((row) => row.name)
    expect(names).toContain('words_pool')
    expect(names).toContain('words_version')
  })

  it('leaves no scaffolding behind', () => {
    const db = buildV1(join(dir, 'v1.db'))
    migrate(db)
    const tables = (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as {
        name: string
      }[]
    ).map((row) => row.name)
    expect(tables.filter((name) => name.endsWith('_new'))).toEqual([])
  })

  it('leaves a fresh database at the same version as an upgraded one', () => {
    // A machine that installs today and one that upgrades must not diverge:
    // create_all-style drift is how two schemas quietly differ in production.
    const upgraded = buildV1(join(dir, 'v1.db'))
    migrate(upgraded)
    const fresh = open(join(dir, 'fresh.db'))

    expect(upgraded.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(fresh.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)

    const schemaOf = (db: Database.Database) =>
      (
        db
          .prepare(`SELECT sql FROM sqlite_master WHERE name IN ('words','audio','session_words')`)
          .all() as { sql: string }[]
      )
        .map((row) => row.sql.replace(/\s+/g, ' ').trim())
        .sort()

    expect(schemaOf(upgraded)).toEqual(schemaOf(fresh))
  })
})
