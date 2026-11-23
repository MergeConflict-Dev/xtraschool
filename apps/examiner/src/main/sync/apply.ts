import type { Database } from '../db'
import type { SyncDelta, SyncWord } from '../api/sync-contract'

/**
 * Writing a delta into the local database (EX-004).
 *
 * The rule the whole engine rests on: **one transaction per page, with the
 * version bump inside it.** Either the words land and `sync_state` moves, or
 * neither does. The alternative -- apply, then record -- loses the whole page
 * on a crash between the two, and records a version for words that are not
 * there on a crash the other way round. The second is worse, because nothing
 * will ever send that page again: the next sync asks for changes *after* a
 * version it never actually received.
 *
 * That is also why `server_version` is taken from the page rather than from
 * the words in it. A page whose rows are all deletions has no word versions
 * to take a maximum of, and a page with `has_more` is explicitly not the end.
 */

/** Keys in `sync_state`. Strings rather than an enum: they are in a database
 *  that outlives this build, and a renamed key is a sync that starts over. */
export const SyncKey = {
  version: 'words_version',
  lastSyncedAt: 'words_last_synced_at',
  /** Which portal the words in this database came from. See `adoptPortal`. */
  portal: 'words_portal',
} as const

export interface ApplyCounts {
  added: number
  updated: number
  deleted: number
}

export function readVersion(db: Database): number {
  const row = db.prepare(`SELECT value FROM sync_state WHERE key = ?`).get(SyncKey.version) as
    { value: string | null } | undefined
  const parsed = Number(row?.value ?? 0)
  // A corrupt or absent value means "start from the beginning", which is
  // slow and correct. Guessing a number would be fast and wrong.
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

export function readLastSyncedAt(db: Database): string | null {
  const row = db.prepare(`SELECT value FROM sync_state WHERE key = ?`).get(SyncKey.lastSyncedAt) as
    { value: string | null } | undefined
  return row?.value ?? null
}

function putState(db: Database, key: string, value: string, now: string): void {
  db.prepare(
    `INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now)
}

/**
 * Applies one page and advances the stored version, in one transaction.
 *
 * Returns what changed, which is what the progress UI counts and what
 * EX-005's "n new words" toast reads.
 */
export function applyDelta(db: Database, delta: SyncDelta, now: string): ApplyCounts {
  const upsert = db.prepare(
    `INSERT INTO words (id, level, class_number, scope, word, meaning, phonetic,
                        audio_url, audio_sha256, version, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
     ON CONFLICT (id) DO UPDATE SET
       level        = excluded.level,
       class_number = excluded.class_number,
       scope        = excluded.scope,
       word         = excluded.word,
       meaning      = excluded.meaning,
       phonetic     = excluded.phonetic,
       audio_url    = excluded.audio_url,
       audio_sha256 = excluded.audio_sha256,
       version      = excluded.version,
       -- A word that comes back in a delta is a word that is current again.
       -- The portal can un-withdraw one, and an examiner whose copy stayed
       -- deleted would be drawing from a smaller pool than everybody else.
       deleted_at   = NULL,
       updated_at   = excluded.updated_at`,
  )

  // Soft, matching the portal. The row stays because a finished session
  // still refers to it, and session_words denormalises the text precisely so
  // that the record does not change underneath it.
  const withdraw = db.prepare(
    `UPDATE words SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
  )

  const existing = db.prepare(`SELECT 1 FROM words WHERE id = ?`)

  const counts: ApplyCounts = { added: 0, updated: 0, deleted: 0 }

  const run = db.transaction(() => {
    for (const word of delta.words) {
      const seen = existing.get(word.id) !== undefined
      upsert.run(
        word.id,
        word.level,
        // ?? null, not undefined: better-sqlite3 refuses undefined, and a
        // portal older than classes simply omits the field.
        word.class_number ?? null,
        word.scope,
        word.word,
        word.meaning,
        // Same reason as class_number above: a portal that predates this
        // field omits it, and better-sqlite3 refuses undefined.
        word.phonetic ?? null,
        word.audio_url,
        word.audio_hash,
        word.version,
        word.updated_at,
      )
      if (seen) counts.updated += 1
      else counts.added += 1
    }

    for (const id of delta.deleted) {
      const result = withdraw.run(now, now, id)
      // Only count a withdrawal that withdrew something. A delta may repeat
      // a deletion the app already has, and reporting "3 words removed" to
      // an examiner who lost none is a message that erodes trust in the rest.
      if (result.changes > 0) counts.deleted += 1
    }

    putState(db, SyncKey.version, String(delta.server_version), now)
    // Written per page rather than at the end: a sync interrupted halfway
    // did synchronise, and an examiner looking at "last synced: never" after
    // four of five pages landed is being told something untrue.
    putState(db, SyncKey.lastSyncedAt, now, now)
  })

  run()
  return counts
}

/**
 * Words that should have audio on disk but do not yet. EX-011 plays these.
 *
 * `ids` narrows the answer to the words of one page, which is what the sync
 * loop asks for: it fetches a page's recordings straight after applying the
 * page, while the signed URLs in those rows are still young. Called without
 * it, this reports every word still missing audio, which is how a run finds
 * what slipped past it.
 */
export function wordsNeedingAudio(db: Database, ids?: readonly string[]): SyncWord[] {
  // An empty page asks for nothing. Without this the `IN ()` below would be
  // a syntax error, and "this page carried no words" is an ordinary thing
  // for a delta of pure withdrawals to say.
  if (ids !== undefined && ids.length === 0) return []

  // A page is at most SYNC_PAGE_LIMIT rows, well inside SQLite's variable
  // limit, so the ids are bound as parameters rather than pasted into SQL.
  const filter = ids === undefined ? '' : `AND w.id IN (${ids.map(() => '?').join(', ')})`

  return db
    .prepare(
      `SELECT w.id, w.word, w.meaning, w.level, w.scope, w.version,
              w.audio_url AS audio_url, w.audio_sha256 AS audio_hash, w.updated_at
         FROM words w
         -- Only the Indian recording counts as "have it". Piper's British
         -- one is made on this machine and is never downloaded, so joining
         -- without the voice would report every spoken word as already
         -- fetched and nothing would ever come down.
         LEFT JOIN audio a ON a.word_id = w.id AND a.voice = 'indian'
        WHERE w.deleted_at IS NULL
          AND w.audio_url IS NOT NULL
          AND (a.word_id IS NULL OR a.sha256 <> w.audio_sha256)
          ${filter}
        ORDER BY w.id`,
    )
    .all(...(ids ?? [])) as SyncWord[]
}

/** Clears the local word list and the version. Used when the portal answers
 *  `sync_reset`: the version this machine holds is no longer a valid
 *  starting point, so the only correct move is to fetch everything again. */
/**
 * Make sure the word list belongs to the portal now configured.
 *
 * Sync is a delta by version, so a word that is simply *absent* from the
 * portal is indistinguishable from one that has not changed: there is no
 * instruction to delete it, and it stays for ever. Withdrawing a word is
 * fine -- that is a soft delete, the version moves, and the delta carries
 * it. Pointing the app at a different portal is not: the whole of the old
 * portal's list is inherited permanently, mixed in with the new one's and
 * indistinguishable from it on screen.
 *
 * Found on 2026-11-18 on a development machine that had synced against
 * localhost and then against staging: 3,674 words from the first were still
 * there, including 240 carrying a placeholder meaning that had never
 * existed outside that laptop. The shipped build bakes one URL and cannot
 * change it, which is why this had not bitten -- but the URL *does* change
 * between builds, and the release that first points at production would
 * have handed every upgraded laptop the whole of staging.
 *
 * So the list is stamped with its portal, and a portal it does not
 * recognise means start again. Returns true when it dropped the list.
 */
export function adoptPortal(db: Database, portal: string, now: string): boolean {
  const row = db.prepare(`SELECT value FROM sync_state WHERE key = ?`).get(SyncKey.portal) as
    { value: string } | undefined

  const current = (portal ?? '').trim()
  if (row?.value === current) return false

  // An unstamped database is either brand new, or one that synced before
  // this existed. Both are only safe to keep if they are empty: anything
  // already downloaded came from a portal nobody recorded, and guessing it
  // was this one is the bug all over again.
  const empty = (db.prepare(`SELECT count(*) AS n FROM words`).get() as { n: number }).n === 0
  const stamping = row === undefined && empty

  const run = db.transaction(() => {
    if (!stamping) {
      db.prepare(`DELETE FROM words`).run()
      putState(db, SyncKey.version, '0', now)
    }
    putState(db, SyncKey.portal, current, now)
  })
  run()
  return !stamping
}

export function resetWords(db: Database, now: string): void {
  const run = db.transaction(() => {
    // audio rows cascade from words; session_words does not reference them.
    db.prepare(`DELETE FROM words`).run()
    putState(db, SyncKey.version, '0', now)
  })
  run()
}
