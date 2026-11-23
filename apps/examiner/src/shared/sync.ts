/**
 * What the renderer knows about syncing (EX-004, EX-005).
 *
 * Imports nothing. The renderer compiles this file too, so it may not reach
 * `electron`, the database, or the contract types that describe the wire --
 * those are the main process's business, and a shape that leaked across
 * would make the bridge a place where the API's field names matter.
 */

/**
 * Where a running sync has got to.
 *
 * 'words' and 'audio' now alternate, once per page, rather than running as
 * two halves of the sync. A page's recordings are fetched the moment the
 * page lands, because the URLs carrying them expire -- see the note on the
 * download step in main/sync/index.ts. The phase therefore says which of
 * the two the engine is busy with at this instant, not which half of the
 * run it is in, and both counts below climb throughout.
 */
export type SyncPhase = 'words' | 'audio' | 'done' | 'failed'

export interface SyncProgress {
  phase: SyncPhase
  /** Words applied so far this run. */
  words: number
  /**
   * How many words this run expects in all, from the status poll taken
   * before the first page.
   *
   * Zero when the portal could not be asked, and the bar then counts up
   * without a ceiling rather than inventing one: a progress bar that
   * guesses its total is worse than one that only counts.
   */
  wordsTotal: number
  /**
   * Recordings finished with so far, failures included.
   *
   * Not "stored": a word whose recording the portal cannot serve is done
   * with, and a bar that stalled on it would be reporting the wrong thing.
   * What actually landed is in the outcome's AudioCounts.
   */
  audio: number
  /**
   * How many recordings this run has so far discovered it needs.
   *
   * Climbs as pages arrive rather than being known at the start: only a
   * fetched page says which of its words carry audio, so this is the
   * honest total -- "1,200 of 1,250 so far" -- not a prediction.
   */
  audioTotal: number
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
