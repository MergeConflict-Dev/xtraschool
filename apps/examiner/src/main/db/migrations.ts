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
  {
    version: 2,
    name: 'word ids are the portal’s UUIDs, not integers',
    sql: `
-- The portal issues UUIDs for words (PT-038), not integers.
--
-- v1 declared 'words.id INTEGER', on the assumption that the server would
-- allocate sequential ids. It does not: every table in the portal uses a
-- UUID primary key (apps/api/.../models/base.py), and words are not the
-- exception -- a sequential id would leak the size of the word list and the
-- order words were added, which is the house rule's whole point.
--
-- The tables are STRICT, so the declared type is enforced and an id would
-- arrive as a string into an INTEGER column and be refused. SQLite cannot
-- ALTER a column's type either, so this is the twelve-step rebuild.
--
-- Existing rows are kept, cast to text. On a developer's machine they are
-- the negative ids from scripts/seed-words.mjs; nothing has shipped, so
-- there are no real ones anywhere. EX-004's first sync replaces them.

-- Built first, while the old tables still exist to copy from.
CREATE TABLE words_new (
  id           TEXT    PRIMARY KEY,
  level        INTEGER NOT NULL CHECK (level IN (1, 2)),
  scope        TEXT    NOT NULL,
  word         TEXT    NOT NULL,
  meaning      TEXT,
  audio_url    TEXT,
  audio_sha256 TEXT,
  version      INTEGER NOT NULL,
  deleted_at   TEXT,
  updated_at   TEXT    NOT NULL
) STRICT;

INSERT INTO words_new (id, level, scope, word, meaning, audio_url, audio_sha256,
                       version, deleted_at, updated_at)
SELECT CAST(id AS TEXT), level, scope, word, meaning, audio_url, audio_sha256,
       version, deleted_at, updated_at
  FROM words;

-- References words_new deliberately. ALTER TABLE ... RENAME rewrites the
-- REFERENCES clause in step three, so this ends up pointing at 'words'.
-- Pointing it at the old 'words' instead would mean dropping that table
-- while a child referenced it, and with foreign_keys ON that cascades the
-- rows straight back out of this one.
CREATE TABLE audio_new (
  word_id    TEXT    PRIMARY KEY REFERENCES words_new (id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,
  bytes      INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  fetched_at TEXT    NOT NULL
) STRICT;

INSERT INTO audio_new (word_id, path, bytes, sha256, fetched_at)
SELECT CAST(word_id AS TEXT), path, bytes, sha256, fetched_at FROM audio;

-- session_words.word_id has no foreign key, by design: the row denormalises
-- the word so a session's record cannot change underneath it. It still has
-- to hold the same kind of id, because PT-042 uploads it.
CREATE TABLE session_words_new (
  session_id TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  word_id    TEXT    NOT NULL,
  level      INTEGER NOT NULL CHECK (level IN (1, 2)),
  word       TEXT    NOT NULL,
  plays      INTEGER NOT NULL DEFAULT 0,
  asked_at   TEXT    NOT NULL,
  PRIMARY KEY (session_id, seq)
) STRICT;

INSERT INTO session_words_new (session_id, seq, word_id, level, word, plays, asked_at)
SELECT session_id, seq, CAST(word_id AS TEXT), level, word, plays, asked_at
  FROM session_words;

-- Children first, so nothing references 'words' when it goes.
DROP TABLE audio;
DROP TABLE session_words;
DROP TABLE words;

ALTER TABLE words_new RENAME TO words;
ALTER TABLE audio_new RENAME TO audio;
ALTER TABLE session_words_new RENAME TO session_words;

-- Dropped with their table, so they are rebuilt by hand.
CREATE INDEX words_pool ON words (level, scope) WHERE deleted_at IS NULL;
CREATE INDEX words_version ON words (version);
`,
  },
  {
    version: 3,
    name: 'words carry the class they belong to',
    sql: `
-- The portal gained words.class_number, and the examiner picks a class when
-- setting up a session: only that class's words are drawn.
--
-- Nullable, and no backfill. A word synced before the portal had classes,
-- or one an organiser has not assigned yet, has none -- and a word with no
-- class is never drawn. Guessing a class here would put the wrong words in
-- front of a child, which is worse than an empty session the examiner can
-- see and ask about.
--
-- ALTER TABLE ADD COLUMN rather than the twelve-step rebuild v2 needed: this
-- adds a nullable column with no default, which SQLite does in place.

ALTER TABLE words ADD COLUMN class_number INTEGER;

-- Session setup filters on class first, then level and scope.
CREATE INDEX words_class ON words (class_number, level, scope);

-- Preferences that belong to this installation rather than to the word
-- list. Separate from sync_state, which is the portal's version cursor and
-- is wiped by a full resync -- these must survive one.
CREATE TABLE app_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
`,
  },
  {
    version: 4,
    name: 'clear the cached audio so every word is spoken again',
    sql: `
-- Piper was being handed a bare word with no punctuation, and a model given
-- no sentence-final context clips the last phoneme. ELEPHANT came out as
-- "elepan" and the "-nt" was not quiet, it was absent: adding a full stop
-- makes the word 152 ms longer, which no change of volume could do.
--
-- The fix is in tts/piper.ts. This migration is the consequence of it:
-- every word already spoken is cached with its ending missing, and the
-- cache is keyed on the word id, so nothing would ever regenerate.
--
-- The rows go, not the files. pruneAudio already deletes files with no row,
-- so the orphans are swept on the next run rather than being chased here
-- while the app is starting.
DELETE FROM audio;
`,
  },
  {
    version: 5,
    name: 'a phonetic spelling, for the national first round',
    sql: `
-- The student is shown the transcription and spells the word from it;
-- nothing is played. Only that round uses this, so it is null for nearly
-- every row.
--
-- ALTER TABLE ADD COLUMN, not a table rebuild: SQLite supports it, it keeps
-- the existing rows and indexes in place, and a rebuild here would mean
-- copying the whole word list to add one nullable column. Migrations 2 and 3
-- rebuilt because they changed a column's type and its constraints; this
-- changes nothing that exists.
ALTER TABLE words ADD COLUMN phonetic TEXT;
`,
  },
  {
    version: 6,
    name: 'two voices, so a word can hold a recording of each',
    sql: `
-- The examiner now chooses between a British voice (Piper, on this machine)
-- and an Indian one (generated by the portal and downloaded). Both can be
-- cached for the same word, and the table could hold only one: its primary
-- key was word_id alone, written when there was one source and no way to be
-- wrong about which.
--
-- A rebuild rather than ADD COLUMN, because the primary key itself changes.
-- Existing rows are all Piper's -- nothing has ever downloaded a recording,
-- since no word has ever carried an audio_url -- so they are adopted as
-- 'british' rather than thrown away. A examiner who has run sessions keeps
-- every word already spoken.
CREATE TABLE audio_new (
  word_id    TEXT    NOT NULL REFERENCES words (id) ON DELETE CASCADE,
  -- 'british' or 'indian'. Text rather than a number: this is read in a
  -- debug session more often than it is written, and 'indian' needs no
  -- lookup table to understand.
  voice      TEXT    NOT NULL,
  path       TEXT    NOT NULL,
  bytes      INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  fetched_at TEXT    NOT NULL,
  PRIMARY KEY (word_id, voice)
) STRICT;

INSERT INTO audio_new (word_id, voice, path, bytes, sha256, fetched_at)
  SELECT word_id, 'british', path, bytes, sha256, fetched_at FROM audio;

DROP TABLE audio;
ALTER TABLE audio_new RENAME TO audio;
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
