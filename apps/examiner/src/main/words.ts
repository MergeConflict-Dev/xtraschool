import type { Database } from './db'
import type { Level, Scope } from '../shared/exam'
import type { WordPage, WordQuery, WordRow } from '../shared/words'

/**
 * Reading the local word list for the word-list screen (EX-006).
 *
 * Separate from `exam/pool.ts`, which loads the whole pool into memory once
 * when a session starts. This is the opposite shape: fifteen rows at a time,
 * filtered and searched, for a person reading a table. Sharing one function
 * between them would mean either the screen holding four thousand rows it
 * will not draw, or the exam engine hitting the disk per draw -- and a draw
 * that waits on a disk is a draw that can stall in front of a room of
 * children.
 *
 * Filtering happens in SQL rather than in the renderer. The renderer gets
 * only the page it shows, so the word list a screen holds is never the whole
 * list, and search stays fast at the size this grows to.
 */

const PAGE_SIZE = 15

/** `scope=national` means "words an examiner running the national contest
 *  would draw", which still includes any left marked `both`. This screen
 *  exists to answer "what does this machine actually hold", and a stale
 *  copy of the list holds 'both' -- hiding those would make the screen
 *  disagree with the pool the session draws from, which is the one thing it
 *  must never do. Matches `exam/pool.ts`; see the note there.
 *
 *  'all' is this screen's own "no filter", and is not a scope a word can
 *  have. It took over the job the old 'both' setting used to do here. */
function scopeClause(scope: Scope | 'all'): { sql: string; params: string[] } {
  if (scope === 'all') return { sql: '', params: [] }
  return { sql: ' AND scope IN (?, ?)', params: [scope, 'both'] }
}

function searchClause(q: string): { sql: string; params: string[] } {
  const term = q.trim()
  if (!term) return { sql: '', params: [] }
  // LIKE with both wildcards, escaped. SQLite's LIKE is case-insensitive for
  // ASCII by default, which is what a search box over English words wants.
  // A user typing 100% should not match everything.
  const escaped = term.replace(/[\\%_]/g, (c) => `\\${c}`)
  const pattern = `%${escaped}%`
  return {
    sql: " AND (word LIKE ? ESCAPE '\\' OR meaning LIKE ? ESCAPE '\\')",
    params: [pattern, pattern],
  }
}

function levelClause(level: Level | 'all'): { sql: string; params: number[] } {
  if (level === 'all') return { sql: '', params: [] }
  return { sql: ' AND level = ?', params: [level] }
}

export function listWords(db: Database, query: WordQuery): WordPage {
  const scope = scopeClause(query.scope)
  const search = searchClause(query.q)
  const level = levelClause(query.level)

  const where = `WHERE deleted_at IS NULL${scope.sql}${search.sql}${level.sql}`
  const params = [...scope.params, ...search.params, ...level.params]

  const counted = db.prepare(`SELECT count(*) AS n FROM words ${where}`).get(...params) as {
    n: number
  }

  // Clamped rather than trusted: the renderer is typed, but a page number
  // past the end would return an empty table that looks like "no matches"
  // for a search that has plenty.
  const pages = Math.max(1, Math.ceil(counted.n / PAGE_SIZE))
  const page = Math.min(Math.max(1, Math.trunc(query.page) || 1), pages)

  const rows = db
    .prepare(
      `SELECT id, word, meaning, phonetic, level, class_number, scope, version,
              audio_sha256 IS NOT NULL AS has_audio_on_portal,
              (SELECT count(*) FROM audio a
                WHERE a.word_id = words.id AND a.voice = 'indian') AS cached
         FROM words ${where}
        ORDER BY word COLLATE NOCASE ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, PAGE_SIZE, (page - 1) * PAGE_SIZE) as {
    id: string
    word: string
    meaning: string | null
    phonetic: string | null
    level: number
    class_number: number | null
    scope: string
    version: number
    has_audio_on_portal: number
    cached: number
  }[]

  return {
    rows: rows.map((row): WordRow => ({
      id: row.id,
      word: row.word,
      meaning: row.meaning,
      phonetic: row.phonetic,
      level: row.level === 2 ? 2 : 1,
      classNumber: row.class_number,
      scope: row.scope as Scope,
      version: row.version,
      // Two separate facts, because they fail differently: the portal has
      // no audio for this word yet (PT-039 has not run), or it has and
      // this machine has not fetched it. The first is nobody's problem
      // here; the second means the fallback voice will be used.
      hasAudio: row.has_audio_on_portal === 1,
      cached: row.cached > 0,
    })),
    total: counted.n,
    page,
    pageSize: PAGE_SIZE,
  }
}

export { PAGE_SIZE }
