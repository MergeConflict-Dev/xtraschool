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
} as const

export type AppStateKey = (typeof AppStateKey)[keyof typeof AppStateKey]

export function readFlag(db: Database, key: AppStateKey): boolean {
  const row = db.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key) as
    { value: string } | undefined
  return row?.value === '1'
}

export function writeFlag(db: Database, key: AppStateKey, value: boolean, now: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value ? '1' : '0', now)
}
