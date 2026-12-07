import type { Database } from './index'

/**
 * Preferences belonging to this installation (EX-017).
 *
 * Separate from `sync_state`, which is the portal's version cursor and is
 * wiped by a full resync. An examiner who has read the screen-share
 * checklist has still read it after the word list is rebuilt.
 */

export const AppStateKey = {
  /** The examiner has seen the "before you share your screen" card. */
  shareChecklistSeen: 'share_checklist_seen',
  /** Words asked at Level 1 before Level 2 starts by itself. */
  wordsPerLevel: 'words_per_level',
  /** The app version that made the recordings now in the audio folder. */
  audioBuiltBy: 'audio_built_by',
  /** Which voice the examiner last chose on the stage. */
  voice: 'voice',
  /**
   * The last answer the portal gave about which scopes may be run.
   *
   * Comma-separated. Not a cache in the offline sense -- it is read only
   * when the portal cannot be reached, so a two-second blip between two
   * children does not stop the evening. See main/settings.ts.
   */
  allowedScopes: 'allowed_scopes',
} as const

export type AppStateKey = (typeof AppStateKey)[keyof typeof AppStateKey]

/** A stored string, or null when nothing has been written yet. */
export function readText(db: Database, key: AppStateKey): string | null {
  const row = db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key) as
    { value: string } | undefined
  return row?.value ?? null
}

export function writeText(db: Database, key: AppStateKey, value: string, now: string): void {
  write(db, key, value, now)
}

export function readFlag(db: Database, key: AppStateKey): boolean {
  const row = db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key) as
    { value: string } | undefined
  return row?.value === '1'
}

export function writeFlag(db: Database, key: AppStateKey, value: boolean, now: string): void {
  write(db, key, value ? '1' : '0', now)
}

/**
 * A stored number, clamped on the way out rather than trusted.
 *
 * The table is a text key-value store that anything in this process can
 * write, and the value ends up controlling when a contest changes level. A
 * row holding "0", "abc" or nothing at all must give the default, not a
 * session that switches level immediately or never.
 */
export function readNumber(
  db: Database,
  key: AppStateKey,
  fallback: number,
  { min, max }: { min: number; max: number },
): number {
  const row = db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key) as
    { value: string } | undefined
  const parsed = Number(row?.value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback
  return parsed
}

export function writeNumber(db: Database, key: AppStateKey, value: number, now: string): void {
  write(db, key, String(value), now)
}

function write(db: Database, key: AppStateKey, value: string, now: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now)
}
