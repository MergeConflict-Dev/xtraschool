import type { AskedWord, Level, Scope } from '../../shared/exam'
import type { Database } from '../db'
import type { SessionRecorder } from './session'

/**
 * The session, written to SQLite as it happens.
 *
 * Four small statements, prepared once. better-sqlite3 is synchronous, so
 * each of these has landed by the time the engine's method returns -- which
 * is the property the whole write-as-you-go design rests on.
 */
export function sqliteRecorder(db: Database): SessionRecorder {
  const begin = db.prepare(
    `INSERT INTO sessions (id, scope, started_level, started_at)
     VALUES (?, ?, ?, ?)`,
  )

  const wordAsked = db.prepare(
    `INSERT INTO session_words (session_id, seq, word_id, level, word, plays, asked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )

  const playsChanged = db.prepare(
    `UPDATE session_words SET plays = ? WHERE session_id = ? AND seq = ?`,
  )

  const end = db.prepare(`UPDATE sessions SET ended_at = ? WHERE id = ?`)

  return {
    begin(session: { id: string; scope: Scope; startedLevel: Level; startedAt: string }) {
      begin.run(session.id, session.scope, session.startedLevel, session.startedAt)
    },

    wordAsked(sessionId: string, word: AskedWord, askedAt: string) {
      wordAsked.run(sessionId, word.seq, word.wordId, word.level, word.word, word.plays, askedAt)
    },

    playsChanged(sessionId: string, seq: number, plays: number) {
      playsChanged.run(plays, sessionId, seq)
    },

    end(sessionId: string, endedAt: string) {
      end.run(endedAt, sessionId)
    },
  }
}
