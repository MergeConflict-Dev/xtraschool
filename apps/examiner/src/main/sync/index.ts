import { join } from 'node:path'

import { ApiError, NetworkError, NotConfiguredError, type FetchLike } from '../api/client'
import {
  SyncEndpoint,
  SyncErrorCodes,
  SYNC_PAGE_LIMIT,
  type SessionUpload,
  type SessionUploadResult,
  type SyncDelta,
  type SyncStatus,
} from '../api/sync-contract'
import type { AuthService } from '../auth'
import type { Database } from '../db'
import type { SyncOutcome, SyncPhase, SyncProgress, SyncState } from '../../shared/sync'
import { applyDelta, readLastSyncedAt, readVersion, resetWords, wordsNeedingAudio } from './apply'
import { buildUpload, pendingUploads } from './sessions'
import { AUDIO_DIR, downloadAll, pruneAudio } from './audio'

/**
 * The word sync engine (EX-004).
 *
 * Pulls `?since=<version>` deltas until the portal says there are no more,
 * applies each page in its own transaction, then downloads any audio the
 * machine is missing. The order is deliberate: the word list is what a
 * session needs to run at all, and audio is what makes it sound right. An
 * examiner interrupted after the words and before the MP3s can still hold a
 * contest through the fallback voice.
 *
 * **A session pauses sync.** The pool is read once when a session starts
 * (EX-008), so a sync landing mid-session cannot change what is being drawn
 * -- but it can take the disk and the network at the moment the examiner
 * least wants either, and `audio` rows moving under a playing file is a
 * problem nobody needs. EX-005's 60-second poll is paused for the same
 * reason and shows its badge afterwards.
 *
 * **One sync at a time.** Two concurrent syncs would both read the same
 * starting version, fetch overlapping pages and write each other's words.
 * The second caller gets the first one's promise, which is the same single
 * flight the auth refresh uses and for the same reason.
 */

const AGAIN_AFTER_MS = 500

export interface SyncDeps {
  readonly db: Database
  readonly auth: AuthService
  readonly userDataDir: string
  readonly fetch: FetchLike
  readonly now: () => Date
  readonly onProgress: (progress: SyncProgress) => void
  /** True while a session is running. Sync refuses rather than queues. */
  readonly sessionRunning: () => boolean
  /** This machine's device id, recorded against every session. */
  readonly deviceId: string
}

export class SyncService {
  readonly #deps: SyncDeps
  #running: Promise<SyncOutcome> | null = null
  #lastOutcome: SyncOutcome | null = null

  constructor(deps: SyncDeps) {
    this.#deps = deps
  }

  get audioDir(): string {
    return join(this.#deps.userDataDir, AUDIO_DIR)
  }

  state(): SyncState {
    const { db } = this.#deps
    return {
      version: readVersion(db),
      lastSyncedAt: readLastSyncedAt(db),
      running: this.#running !== null,
      last: this.#lastOutcome,
    }
  }

  /** Starts a sync, or returns the one already in flight. */
  async sync(): Promise<SyncOutcome> {
    if (this.#deps.sessionRunning()) {
      return { ok: false, reason: 'session_running' }
    }
    this.#running ??= this.#run().finally(() => {
      this.#running = null
    })
    return this.#running
  }

  /**
   * The 60-second poll (EX-005). Cheap by design: one request, three
   * numbers, no words. It runs all day on every machine in the country.
   */
  async status(): Promise<SyncStatus | null> {
    if (this.#deps.sessionRunning()) return null
    try {
      const since = readVersion(this.#deps.db)
      return await this.#deps.auth.authed<SyncStatus>(`${SyncEndpoint.status}?since=${since}`, {
        method: 'GET',
      })
    } catch (err) {
      // Never surfaced. A poll that cannot reach the portal is the normal
      // state of a laptop in a school hall, and a toast every minute saying
      // so is how an examiner learns to ignore toasts.
      if (!(err instanceof NetworkError) && !(err instanceof NotConfiguredError)) {
        console.warn(`[sync] status poll failed: ${String(err)}`)
      }
      return null
    }
  }

  async #run(): Promise<SyncOutcome> {
    const { db, now, onProgress } = this.#deps
    const added = { added: 0, updated: 0, deleted: 0 }
    let pages = 0

    try {
      onProgress({ phase: 'words', done: 0, total: 0 })

      let since = readVersion(db)
      for (;;) {
        const delta = await this.#page(since)
        const counts = applyDelta(db, delta, now().toISOString())
        added.added += counts.added
        added.updated += counts.updated
        added.deleted += counts.deleted
        pages += 1

        onProgress({ phase: 'words', done: added.added + added.updated, total: 0 })

        if (!delta.has_more) break
        // The page's own version, not the one we asked with: resuming from
        // the version we sent would re-fetch the page we just applied, for
        // ever, on any list longer than one page.
        if (delta.server_version <= since) {
          console.warn('[sync] portal reported has_more without advancing the version')
          break
        }
        since = delta.server_version
      }

      const pending = wordsNeedingAudio(db)
      onProgress({ phase: 'audio', done: 0, total: pending.length })
      const audio = await downloadAll(
        db,
        this.audioDir,
        pending,
        this.#deps.fetch,
        now().toISOString(),
        (done, total) => onProgress({ phase: 'audio', done, total }),
      )

      pruneAudio(db, this.audioDir)
      onProgress({ phase: 'done', done: 0, total: 0 })

      const outcome: SyncOutcome = {
        ok: true,
        words: added,
        audio,
        pages,
        at: now().toISOString(),
      }
      this.#lastOutcome = outcome
      return outcome
    } catch (err) {
      onProgress({ phase: 'failed', done: 0, total: 0 })
      const outcome = this.#translate(err)
      this.#lastOutcome = outcome
      return outcome
    }
  }

  async #page(since: number): Promise<SyncDelta> {
    const path = `${SyncEndpoint.delta}?since=${since}&limit=${SYNC_PAGE_LIMIT}`
    try {
      return await this.#deps.auth.authed<SyncDelta>(path, { method: 'GET' })
    } catch (err) {
      // The portal saying the held version is no longer a valid starting
      // point -- a restore from backup, or a list rebuilt wholesale. Start
      // again from zero rather than fail: the alternative is a machine whose
      // word list is frozen at a version nobody will send a delta for again.
      if (err instanceof ApiError && err.code === SyncErrorCodes.syncReset) {
        console.warn('[sync] portal asked for a full resync; clearing the local list')
        resetWords(this.#deps.db, this.#deps.now().toISOString())
        await new Promise((resolve) => setTimeout(resolve, AGAIN_AFTER_MS))
        return this.#deps.auth.authed<SyncDelta>(
          `${SyncEndpoint.delta}?since=0&limit=${SYNC_PAGE_LIMIT}`,
          { method: 'GET' },
        )
      }
      throw err
    }
  }

  /**
   * Uploads one finished session (EX-012).
   *
   * Idempotent by the id this machine generated, so a retry after a timeout
   * updates the portal's row rather than recording the child twice. The
   * local row is marked uploaded only after the portal confirms -- the other
   * order loses a session to a response that never arrived.
   */
  /**
   * Uploads one finished session by id, reading it back from the database.
   *
   * From the database rather than from memory, because the upload that
   * matters most is the retry days later, in a process that never ran the
   * session.
   */
  async uploadSessionById(sessionId: string): Promise<SyncOutcome> {
    const upload = buildUpload(this.#deps.db, sessionId, this.#deps.deviceId)
    if (upload === null) {
      // Not an error worth a reason the UI can show: a session that has not
      // ended is not a result, it is a laptop that was closed.
      return { ok: false, reason: 'portal_error', detail: 'That session is not finished.' }
    }
    return this.uploadSession(upload)
  }

  /**
   * Tries every session the portal has not acknowledged.
   *
   * Run after a sync and at startup. Stops at the first failure rather than
   * grinding through twenty: they will all fail the same way, and twenty
   * attempts against a portal that is down is a retry storm this app would
   * be the cause of.
   */
  async uploadPending(): Promise<{ uploaded: number; left: number }> {
    if (this.#deps.sessionRunning()) return { uploaded: 0, left: 0 }

    const ids = pendingUploads(this.#deps.db)
    let uploaded = 0

    for (const id of ids) {
      const outcome = await this.uploadSessionById(id)
      if (!outcome.ok) break
      uploaded += 1
    }

    return { uploaded, left: pendingUploads(this.#deps.db).length }
  }

  async uploadSession(upload: SessionUpload): Promise<SyncOutcome> {
    try {
      const result = await this.#deps.auth.authed<SessionUploadResult>(SyncEndpoint.sessions, {
        method: 'POST',
        body: upload,
      })
      const at = this.#deps.now().toISOString()
      this.#deps.db
        .prepare(`UPDATE sessions SET uploaded_at = ?, last_error = NULL WHERE id = ?`)
        .run(at, result.id)
      return {
        ok: true,
        words: { added: 0, updated: 0, deleted: 0 },
        audio: { downloaded: 0, failed: 0 },
        pages: 0,
        at,
      }
    } catch (err) {
      const outcome = this.#translate(err)
      this.#deps.db
        .prepare(
          `UPDATE sessions SET upload_attempts = upload_attempts + 1, last_error = ?
            WHERE id = ?`,
        )
        .run(outcome.ok ? null : outcome.reason, upload.id)
      return outcome
    }
  }

  /**
   * Failures the renderer can act on, and nothing it cannot.
   *
   * A network failure is never a sign-out and never an error dialog. This
   * app is built so a session runs start to finish with the network down,
   * and an examiner told "sync failed" in red at the moment the wifi drops
   * has been given a problem they do not have.
   */
  #translate(err: unknown): SyncOutcome {
    if (err instanceof NotConfiguredError) return { ok: false, reason: 'not_configured' }
    if (err instanceof NetworkError) return { ok: false, reason: 'offline' }
    if (err instanceof ApiError) {
      if (err.status === 401 || err.status === 403) return { ok: false, reason: 'signed_out' }
      return { ok: false, reason: 'portal_error', detail: err.detail }
    }
    console.error('[sync] unexpected failure', err)
    return { ok: false, reason: 'portal_error' }
  }
}

export type { SyncPhase, SyncProgress, SyncState, SyncOutcome }
