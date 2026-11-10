/**
 * What the renderer knows about syncing (EX-004, EX-005).
 *
 * Imports nothing. The renderer compiles this file too, so it may not reach
 * `electron`, the database, or the contract types that describe the wire --
 * those are the main process's business, and a shape that leaked across
 * would make the bridge a place where the API's field names matter.
 */

/** Where a running sync has got to. 'words' first, then 'audio': the list is
 *  what a session needs to run at all, the MP3s are what make it sound
 *  right, and an examiner interrupted between the two can still hold a
 *  contest through the fallback voice. */
export type SyncPhase = 'words' | 'audio' | 'done' | 'failed'

export interface SyncProgress {
  phase: SyncPhase
  done: number
  /** Zero while counting words: the portal does not say how many are coming
   *  until the last page, and a progress bar that invents a total is worse
   *  than one that counts up. */
  total: number
}

export interface SyncCounts {
  added: number
  updated: number
  deleted: number
}

export interface AudioCounts {
  downloaded: number
  failed: number
}

/**
 * Why a sync did not happen, in the words the UI chooses a message from.
 *
 * 'offline' is deliberately separate from 'portal_error': the first is the
 * normal state of a laptop in a school hall and is reported quietly, the
 * second means the portal answered and said no, which somebody has to act
 * on. 'signed_out' is the only one that ends with the examiner being asked
 * to sign in again.
 */
export type SyncFailure =
  'offline' | 'not_configured' | 'signed_out' | 'portal_error' | 'session_running'

export type SyncOutcome =
  | { ok: true; words: SyncCounts; audio: AudioCounts; pages: number; at: string }
  | { ok: false; reason: SyncFailure; detail?: string }

export interface SyncState {
  /** The highest portal version this machine holds. */
  version: number
  lastSyncedAt: string | null
  running: boolean
  last: SyncOutcome | null
}

/** How a finished session's upload stands (EX-012). */
export interface UploadState {
  uploaded: boolean
  /** How many times it has been tried. Shown after the first failure,
   *  so an examiner can see it is being retried rather than ignored. */
  attempts: number
  lastError: string | null
  /** Other finished sessions still waiting, this one excluded. */
  pending: number
}

/** The 60-second poll's answer, as the renderer sees it (EX-005). */
export interface SyncAvailability {
  hasUpdates: boolean
  pending: number
}
