/**
 * The examiner sync and session endpoints, as this client expects them.
 *
 * PT-042 implements the other side and is Backlog at the time of writing, so
 * this file is the specification rather than a description -- the same
 * arrangement as api/contract.ts for PT-041, and for the same reason: the
 * client had to be built against something, and a contract in a typed file
 * both sides read beats one in a conversation. `scripts/fake-portal.mjs`
 * implements exactly this, which makes it an executable copy; the test in
 * sync-contract.test.ts runs the real engine against it over real HTTP.
 *
 * DEVELOPMENT.md section 3.7 names the three:
 *
 *   GET  /examiner/sync?since=<version>   delta of words, deleted ids, server_version
 *   GET  /examiner/sync/status?since=<v>  has_updates -- lightweight, polled every 60 s
 *   POST /examiner/sessions               upload a finished session, idempotent
 *
 * The word shape is PT-038's, which now exists: ids are UUID strings, and
 * `version` is a bigint from a Postgres sequence that a trigger advances on
 * every insert and update. That is what makes `since` work at all -- a
 * withdrawal is an UPDATE and so carries a new version, which is why the
 * delta can announce a deletion rather than leaving a row silently absent.
 */

export const SYNC_BASE = '/examiner'

export const SyncEndpoint = {
  delta: `${SYNC_BASE}/sync`,
  status: `${SYNC_BASE}/sync/status`,
  sessions: `${SYNC_BASE}/sessions`,
} as const

/**
 * How many words one request may return.
 *
 * The portal caps it; the client pages until `has_more` is false. A national
 * list is a few thousand words and would fit in one response, but the first
 * sync on a new machine is exactly when the network is least trustworthy --
 * a school's wifi on the morning of a contest -- and a request that has to
 * succeed whole is a request that keeps failing whole.
 */
export const SYNC_PAGE_LIMIT = 500

/** A word as sync delivers it. snake_case, because FastAPI produces it. */
export interface SyncWord {
  id: string
  word: string
  meaning: string | null
  /**
   * The national contest's first round shows this and plays nothing. Null
   * for every other word, which is nearly all of them.
   *
   * Optional on the wire as well as nullable: a portal older than this
   * field omits it entirely, and an examiner that treated the difference
   * between "absent" and "null" as an error would refuse a delta it could
   * otherwise apply.
   */
  phonetic?: string | null
  level: 1 | 2
  /** The school class. Null for a word nobody has assigned one to; those
   *  are never drawn into a session. */
  class_number: number | null
  /**
   * Still includes 'both', because this is what the *server sends*. Words
   * imported before the contest split hold it until the migration has run,
   * and a type that refused it would make this app reject rows it is
   * perfectly able to use. Narrowed once no row holds it.
   */
  scope: 'national' | 'state' | 'both'
  version: number
  /** Null until PT-039 has generated the audio. */
  audio_url: string | null
  /** SHA-256 of the MP3. Null when there is no audio. */
  audio_hash: string | null
  updated_at: string
}

/**
 * One page of changes since a version.
 *
 * `deleted` carries ids rather than whole rows: a withdrawn word has nothing
 * the examiner needs except the fact of its withdrawal, and sending the rest
 * would mean a word the portal has retired arriving as though it were new.
 */
export interface SyncDelta {
  words: SyncWord[]
  deleted: string[]
  /**
   * The highest version in this response. Stored only after the page is
   * applied, so an interrupted sync resumes from the last page that landed
   * rather than from the one that did not.
   */
  server_version: number
  has_more: boolean
}

/** The 60-second poll. Deliberately tiny: it runs all day on every machine. */
export interface SyncStatus {
  has_updates: boolean
  /** How many words and withdrawals are waiting. Drives EX-005's badge. */
  pending: number
  server_version: number
}

/** One asked word, as the portal stores it. */
export interface SessionWordUpload {
  seq: number
  word_id: string
  level: 1 | 2
  /** Denormalised: the portal must record what was asked, not what the
   *  word says today. */
  word: string
  plays: number
  asked_at: string
}

export interface SessionUpload {
  /**
   * The id this machine generated when the session began. The portal keys
   * on it, so a retry after a timeout updates the same row rather than
   * recording the child twice -- which is the whole of the idempotency
   * requirement in the acceptance.
   */
  id: string
  /**
   * Narrower than the word's scope above, and deliberately so: this is what
   * *this app sends*, and it can no longer run a session that is both
   * contests at once. The server keeps accepting 'both' for a while yet, so
   * that a laptop still on an older build can finish uploading sessions it
   * recorded before the split.
   */
  scope: 'national' | 'state'
  started_level: 1 | 2
  started_at: string
  ended_at: string
  device_id: string
  words: SessionWordUpload[]
}

export interface SessionUploadResult {
  id: string
  /** False when the portal already had this session. Not an error. */
  created: boolean
}

/**
 * Error codes this client acts on, beyond the auth ones in contract.ts.
 *
 * `sync_reset` is the one that matters: the portal is telling the app that
 * the version it holds is no longer a valid starting point -- a restore from
 * backup, or a word list rebuilt wholesale. The client answers by syncing
 * from zero rather than by failing, because the alternative is an examiner
 * whose word list is quietly frozen at a version nobody will ever send a
 * delta for again.
 */
export const SyncErrorCodes = {
  syncReset: 'sync_reset',
  sessionRejected: 'session_rejected',
} as const

export type SyncErrorCode = (typeof SyncErrorCodes)[keyof typeof SyncErrorCodes]
