import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import Database from 'better-sqlite3'

import { migrate, SCHEMA_VERSION } from './migrations'

export type { Database } from 'better-sqlite3'

/**
 * The local database. One connection, owned by the main process.
 *
 * The renderer never sees it. Everything it needs arrives over IPC, which
 * keeps SQL on the side of the process boundary that is allowed to touch the
 * disk and means a compromised renderer cannot read a child's results.
 */

export class SchemaTooNewError extends Error {
  constructor(
    readonly found: number,
    readonly expected: number,
  ) {
    super(
      `Database schema is version ${String(found)}, newer than this build understands ` +
        `(${String(expected)}). It was probably written by a later version of the app.`,
    )
    this.name = 'SchemaTooNewError'
  }
}

export interface OpenOptions {
  /** File path, or ':memory:' in tests. */
  readonly file: string
  /** Logger for the migrations actually applied. */
  readonly onMigrate?: (versions: number[]) => void
}

export function openDatabase({ file, onMigrate }: OpenOptions): Database.Database {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })

  const db = new Database(file)

  // SQLite leaves foreign keys OFF for backwards compatibility, per connection
  // and not per database. Without this line every REFERENCES clause in the
  // schema is a comment.
  db.pragma('foreign_keys = ON')

  if (file !== ':memory:') {
    // WAL: a reader does not block the writer. The session being written and
    // the word list being read are concurrent in the normal case, and a crash
    // mid-write recovers from the log instead of losing the file.
    db.pragma('journal_mode = WAL')

    // NORMAL fsyncs at checkpoints rather than every commit. With WAL that is
    // durable against the app crashing, which is the realistic risk here; it
    // trades only the last transaction against sudden power loss, and buys
    // back an fsync on every word asked.
    db.pragma('synchronous = NORMAL')
  }

  // Wait rather than fail if another connection holds the write lock. Five
  // seconds is far longer than any statement here should take, so hitting it
  // means something is wrong and the error is the right outcome.
  db.pragma('busy_timeout = 5000')

  const found = db.pragma('user_version', { simple: true }) as number
  if (found > SCHEMA_VERSION) {
    // Downgrading is the one case migrations cannot handle. Refusing is
    // kinder than running old code against a newer schema and corrupting a
    // session that cannot be re-run.
    db.close()
    throw new SchemaTooNewError(found, SCHEMA_VERSION)
  }

  const applied = migrate(db)
  if (applied.length > 0) onMigrate?.(applied)

  return db
}

/**
 * Closes cleanly, checkpointing the WAL so the .db file stands alone.
 *
 * Without the checkpoint the -wal file carries recent writes, and an examiner
 * who copies just the .db to send us a problem copies a database missing the
 * session they are asking about.
 */
export function closeDatabase(db: Database.Database): void {
  if (!db.open) return
  try {
    db.pragma('wal_checkpoint(TRUNCATE)')
  } catch {
    // An unwritable WAL should not stop the app from exiting.
  }
  db.close()
}
