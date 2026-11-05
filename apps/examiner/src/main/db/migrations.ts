import type { Database } from 'better-sqlite3'

/**
 * Schema history. Append only.
 *
 * Each entry runs once, in order, inside a transaction that also advances
 * `PRAGMA user_version`. Either both land or neither does, so a migration
 * that fails halfway leaves the database on the previous version rather than
 * in a state no code expects.
 *
 * Never edit a migration that has shipped. An examiner's machine has already
 * run it; changing the text here changes only what *new* installs get, and
 * the two silently diverge. Add another one.
 */
export interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'words, audio, sessions, sync_state',
    sql: `
-- ---------------------------------------------------------------- words
-- The local mirror of the portal's word list. 'id' is the server's id, not a
-- local one: sync matches on it, and a local autoincrement would mean keeping
-- a second mapping table for no gain.
CREATE TABLE words (
  id           INTEGER PRIMARY KEY,
  level        INTEGER NOT NULL CHECK (level IN (1, 2)),
  scope        TEXT    NOT NULL,
  word         TEXT    NOT NULL,
  meaning      TEXT,
  audio_url    TEXT,
  audio_sha256 TEXT,
  -- Monotonic server version. 'sync?since=version' resumes from max(version),
  -- so it has to be stored even for rows that are otherwise unchanged.
  version      INTEGER NOT NULL,
  -- Soft delete. A word withdrawn mid-season must stop being drawn, but a
  -- session that already asked it still refers to it, so the row stays.
  deleted_at   TEXT,
  updated_at   TEXT    NOT NULL
) STRICT;

-- The exam engine's only query: the pool for a level and scope. Partial, so
-- withdrawn words cost nothing to skip.
CREATE INDEX words_pool ON words (level, scope) WHERE deleted_at IS NULL;

-- Sync reads max(version) on every launch.
CREATE INDEX words_version ON words (version);

-- ---------------------------------------------------------------- audio
-- One cached MP3 per word. Separate from 'words' because the two change for
-- different reasons: a word's meaning can be corrected without the audio
-- moving, and audio can be regenerated without the word changing.
CREATE TABLE audio (
  word_id    INTEGER PRIMARY KEY REFERENCES words (id) ON DELETE CASCADE,
  -- Relative to the audio directory, so moving the user data folder or
  -- changing the Electron app id does not strand every file.
  path       TEXT    NOT NULL,
  bytes      INTEGER NOT NULL,
  -- Checked against words.audio_sha256 on launch. A half-written file from a
  -- sync that was interrupted is worse than no file: it plays as silence in
  -- front of the room.
  sha256     TEXT    NOT NULL,
  fetched_at TEXT    NOT NULL
) STRICT;

-- --------------------------------------------------------------- sessions
-- Written locally first and uploaded with retry, so a session survives a
-- crash, a flat battery or a venue with no network.
CREATE TABLE sessions (
  -- Generated on this machine. The server cannot allocate it: a session can
  -- begin and end entirely offline.
  id              TEXT    PRIMARY KEY,
  scope           TEXT    NOT NULL,
  -- The level the examiner began with. Not the level of the session: it can
  -- move 1 -> 2 partway, which is why the level lives on each asked word.
  started_level   INTEGER NOT NULL CHECK (started_level IN (1, 2)),
  started_at      TEXT    NOT NULL,
  ended_at        TEXT,
  uploaded_at     TEXT,
  upload_attempts INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT
) STRICT;

-- The upload queue's query: finished, not yet uploaded, oldest first.
CREATE INDEX sessions_pending ON sessions (started_at)
  WHERE ended_at IS NOT NULL AND uploaded_at IS NULL;

-- ----------------------------------------------------------- session_words
-- The asked list. 'seq' is the order within the session, which is what the
-- summary reads back; it is part of the key so two rows cannot claim the
-- same position.
CREATE TABLE session_words (
  session_id TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  word_id    INTEGER NOT NULL,
  -- Denormalised from words on purpose. A word can be edited or withdrawn
  -- between the session and its upload, and the record of what was actually
  -- asked must not change underneath it.
  level      INTEGER NOT NULL CHECK (level IN (1, 2)),
  word       TEXT    NOT NULL,
  plays      INTEGER NOT NULL DEFAULT 0,
  asked_at   TEXT    NOT NULL,
  PRIMARY KEY (session_id, seq)
) STRICT;

-- ------------------------------------------------------------- sync_state
-- Small key/value for sync bookkeeping: the last version seen, when the last
-- successful sync was. A table rather than a JSON file so it participates in
-- the same transaction as the rows it describes -- a version recorded for a
-- batch that did not commit is how a sync silently skips words.
CREATE TABLE sync_state (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL
) STRICT;
`,
  },
]

/**
 * Applies every migration newer than the database's current `user_version`.
 *
 * `user_version` rather than a migrations table: it is a single integer in the
 * file header, it cannot disagree with itself, and reading it does not require
 * the schema to already exist.
 *
 * Returns the versions applied, which is what the caller logs.
 */
export function migrate(db: Database): number[] {
  const current = db.pragma('user_version', { simple: true }) as number
  const pending = MIGRATIONS.filter((m) => m.version > current).sort(
    (a, b) => a.version - b.version,
  )

  const applied: number[] = []

  for (const migration of pending) {
    // One transaction per migration, with the version bump inside it. DDL is
    // transactional in SQLite, so a failure here rolls the schema back too.
    const run = db.transaction(() => {
      db.exec(migration.sql)
      // pragma does not take a bound parameter; the value is an integer from
      // this file, never from input.
      db.pragma(`user_version = ${migration.version}`)
    })
    run()
    applied.push(migration.version)
  }

  return applied
}

/** The version the code expects. Used to refuse a database from the future. */
export const SCHEMA_VERSION = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0)
