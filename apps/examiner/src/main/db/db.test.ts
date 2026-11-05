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

    expect(tables).toEqual(['audio', 'session_words', 'sessions', 'sync_state', 'words'])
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
        .prepare(`INSERT INTO audio (word_id, path, bytes, sha256, fetched_at) VALUES (?,?,?,?,?)`)
        .run(999, 'a.mp3', 1, 'x', 'now'),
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
