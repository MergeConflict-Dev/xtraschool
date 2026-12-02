import type { Level, PoolCounts, Scope } from '../../shared/exam'
import type { Database } from '../db'

/**
 * The words a session may draw from.
 *
 * Read once when the session starts and held in memory for its duration. Not
 * queried per draw, for two reasons: the pool cannot change while a session
 * runs -- EX-005 pauses sync for exactly that reason -- and a draw that
 * depends on the disk is a draw that can stall in front of a room of
 * children. A few thousand rows of word and meaning is a megabyte at most.
 */

export interface PoolWord {
  id: string
  word: string
  meaning: string | null
  phonetic: string | null
  level: Level
}

export type Pool = Record<Level, PoolWord[]>

/**
 * 'both' stays in this clause permanently, even though the portal can no
 * longer produce such a word.
 *
 * The plan was to drop it here once the server had no 'both' rows left. That
 * is the wrong test. The rows that matter are not the server's -- they are
 * the ones in *this* SQLite file, and nothing guarantees it has synced since
 * the split. An examiner who opens the app at a venue with no signal has
 * whatever it last downloaded, and if that is a list where every word says
 * 'both', dropping the clause turns the pool empty and the contest cannot
 * start. The failure would arrive in front of a room of children, on the
 * one machine nobody can reach.
 *
 * One extra bound parameter against that. A laptop that synced this morning
 * matches nothing extra, because no row says 'both' any more.
 */
function scopeClause(scope: Scope): { sql: string; params: string[] } {
  return { sql: 'AND scope IN (?, ?)', params: [scope, 'both'] }
}

interface WordRow {
  id: string
  word: string
  meaning: string | null
  phonetic: string | null
  level: number
}

export function loadPool(db: Database, scope: Scope, classes: readonly number[]): Pool {
  const { sql, params } = scopeClause(scope)

  // deleted_at IS NULL matches the words_pool partial index. A word withdrawn
  // in the portal must stop being drawn, while staying present for the
  // sessions that already asked it.
  //
  // An IN list rather than an equality, because the setup screen offers
  // classes 9-12 as one choice. A word with NULL class still matches
  // nothing, which is exactly right: an unassigned word is not "any class",
  // it is a word nobody has decided about, and guessing would put the wrong
  // words in front of a child.
  const slots = classes.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `SELECT id, word, meaning, phonetic, level
         FROM words
        WHERE deleted_at IS NULL AND class_number IN (${slots}) ${sql}
        ORDER BY id`,
    )
    .all(...classes, ...params) as WordRow[]

  const pool: Pool = { 1: [], 2: [] }
  for (const row of rows) {
    const level = row.level === 2 ? 2 : 1
    pool[level].push({
      id: row.id,
      word: row.word,
      meaning: row.meaning,
      phonetic: row.phonetic,
      level,
    })
  }
  return pool
}

/**
 * Counts for every scope and level at once, for the setup screen's chips.
 *
 * One query rather than six: the screen shows all of them side by side, and
 * six round trips to produce one row of numbers is six chances for them to
 * disagree with each other.
 */
export function poolCounts(db: Database, classes?: readonly number[] | null): PoolCounts {
  // Null or empty means "every class", which is what the home screen shows.
  // A list narrows to the classes the examiner is about to run, so the chips
  // promise the pool the session will actually draw from -- and it is a list
  // because 9-12 is offered as one choice.
  const narrow = classes != null && classes.length > 0
  const where = narrow ? `AND class_number IN (${classes.map(() => '?').join(', ')})` : ''
  const rows = db
    .prepare(
      `SELECT level, scope, count(*) AS n
         FROM words
        WHERE deleted_at IS NULL ${where}
        GROUP BY level, scope`,
    )
    .all(...(narrow ? classes : [])) as {
    level: number
    scope: string
    n: number
  }[]

  // A second query rather than a cleverer single one. The group above is
  // by level and scope; this asks a different question of the same rows,
  // and folding the two together would make both harder to read than the
  // one extra round trip to a local file costs.
  const silent = db
    .prepare(
      `SELECT count(*) AS n
         FROM words
        WHERE deleted_at IS NULL ${where}
          AND audio_url IS NULL
          AND NOT (level = 1 AND phonetic IS NOT NULL)`,
    )
    .get(...(narrow ? classes : [])) as { n: number }

  const counts: PoolCounts = {
    national: { 1: 0, 2: 0 },
    state: { 1: 0, 2: 0 },
    all: { 1: 0, 2: 0 },
    silent: silent.n,
  }

  for (const row of rows) {
    const level: Level = row.level === 2 ? 2 : 1
    // A word still scoped 'both' counts towards national and state alike,
    // which is what the chips mean: "words available if you pick this
    // scope". Matches `scopeClause`, so the number on the chip is the
    // number of words the session will actually draw from.
    if (row.scope === 'national' || row.scope === 'both') counts.national[level] += row.n
    if (row.scope === 'state' || row.scope === 'both') counts.state[level] += row.n
    // Every row once. Not national + state, which double-counts anything
    // still marked 'both'.
    counts.all[level] += row.n
  }

  return counts
}
