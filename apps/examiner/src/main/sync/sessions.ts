import type { SessionUpload, SessionWordUpload } from '../api/sync-contract'
import type { Database } from '../db'

/**
 * Turning a finished session on disk into something to upload (EX-012).
 *
 * The session is written to SQLite as it happens -- EX-008 records each word
 * at the moment it is played -- and uploaded afterwards. That order is the
 * requirement, not an implementation detail: a session that ends because the
 * laptop died is exactly the session nobody can re-run, because the child has
 * gone home.
 *
 * Everything here reads from the database rather than from the engine's
 * in-memory state. The upload that matters most is the retry days later, on
 * a session this process never ran.
 */

interface SessionRow {
  id: string
  scope: string
  started_level: number
  started_at: string
  ended_at: string | null
  upload_attempts: number
}

interface WordRow {
  seq: number
  word_id: string
  level: number
  word: string
  plays: number
  asked_at: string
}

export function buildUpload(
  db: Database,
  sessionId: string,
  deviceId: string,
): SessionUpload | null {
  const session = db
    .prepare(
      `SELECT id, scope, started_level, started_at, ended_at, upload_attempts
         FROM sessions WHERE id = ?`,
    )
    .get(sessionId) as SessionRow | undefined

  // A session still running has nothing to upload yet, and one that never
  // ended is not a result -- it is a laptop that was closed.
  if (!session || session.ended_at === null) return null

  const words = db
    .prepare(
      `SELECT seq, word_id, level, word, plays, asked_at
         FROM session_words WHERE session_id = ? ORDER BY seq`,
    )
    .all(sessionId) as WordRow[]

  return {
    id: session.id,
    scope: session.scope as SessionUpload['scope'],
    started_level: session.started_level === 2 ? 2 : 1,
    started_at: session.started_at,
    ended_at: session.ended_at,
    device_id: deviceId,
    words: words.map((row): SessionWordUpload => ({
      seq: row.seq,
      word_id: row.word_id,
      level: row.level === 2 ? 2 : 1,
      word: row.word,
      plays: row.plays,
      asked_at: row.asked_at,
    })),
  }
}

/**
 * Finished sessions the portal has not acknowledged, oldest first.
 *
 * Oldest first because that is the order they happened in, and a report
 * that fills in from the middle is harder to trust than one that fills in
 * from the start. The partial index `sessions_pending` serves exactly this.
 */
export function pendingUploads(db: Database, limit = 20): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM sessions
        WHERE ended_at IS NOT NULL AND uploaded_at IS NULL
        ORDER BY started_at
        LIMIT ?`,
    )
    .all(limit) as { id: string }[]
  return rows.map((row) => row.id)
}

export function uploadState(
  db: Database,
  sessionId: string,
): { uploaded: boolean; attempts: number; lastError: string | null } | null {
  const row = db
    .prepare(`SELECT uploaded_at, upload_attempts, last_error FROM sessions WHERE id = ?`)
    .get(sessionId) as
    { uploaded_at: string | null; upload_attempts: number; last_error: string | null } | undefined
  if (!row) return null
  return {
    uploaded: row.uploaded_at !== null,
    attempts: row.upload_attempts,
    lastError: row.last_error,
  }
}
