import type { Examiner } from '../../shared/auth'
import {
  clearToken,
  hasStoredToken,
  isSecretStorageAvailable,
  readToken,
  storeToken,
} from '../secrets'

/**
 * The session at rest: one encrypted blob, written and replaced whole.
 *
 * Both tokens and their expiry live together because they are only ever
 * valid together. Rotation replaces all three at once, and a file holding a
 * new access token beside an old refresh token is a file that will sign the
 * examiner out the next time the access token lapses.
 */

export interface StoredSession {
  examiner: Examiner
  accessToken: string
  refreshToken: string
  /**
   * Epoch milliseconds, computed as `now + expires_in` when the response
   * arrived. Derived from the relative value rather than an absolute one
   * from the portal, so a laptop whose clock is a day out still refreshes on
   * time: both ends of the comparison are then this machine's own clock.
   */
  accessExpiresAt: number
  signedInAt: string
}

/**
 * What was on disk. `unreadable` is kept apart from `none` because they mean
 * different things to the examiner: nothing stored here yet, versus
 * credentials this Windows account cannot decrypt -- a profile restored from
 * another machine's backup, usually.
 */
export type StoredRead =
  { kind: 'none' } | { kind: 'session'; session: StoredSession } | { kind: 'unreadable' }

export interface SessionStore {
  available(): boolean
  read(): StoredRead
  write(session: StoredSession): void
  clear(): void
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Partial<StoredSession>
  const examiner = s.examiner as Partial<Examiner> | undefined
  return (
    typeof s.accessToken === 'string' &&
    s.accessToken.length > 0 &&
    typeof s.refreshToken === 'string' &&
    s.refreshToken.length > 0 &&
    typeof s.accessExpiresAt === 'number' &&
    Number.isFinite(s.accessExpiresAt) &&
    typeof s.signedInAt === 'string' &&
    typeof examiner === 'object' &&
    examiner !== null &&
    typeof examiner.id === 'string' &&
    typeof examiner.name === 'string' &&
    typeof examiner.email === 'string'
  )
}

/** Backed by safeStorage. The only implementation the app uses; tests fake it. */
export const secureSessionStore: SessionStore = {
  available: isSecretStorageAvailable,

  read(): StoredRead {
    // Asked before the read, because readToken deletes a blob it cannot
    // decrypt -- after it has run there is no way to tell the two apart.
    const existed = hasStoredToken()
    const raw = readToken()
    if (!raw) return existed ? { kind: 'unreadable' } : { kind: 'none' }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      // Decrypted cleanly and still is not JSON: a blob from a build that
      // stored a bare token. Same outcome as unreadable -- sign in again.
      clearToken()
      return { kind: 'unreadable' }
    }

    if (!isStoredSession(parsed)) {
      console.warn('[auth] stored session is not the shape this build expects, discarding')
      clearToken()
      return { kind: 'unreadable' }
    }

    return { kind: 'session', session: parsed }
  },

  write(session: StoredSession): void {
    storeToken(JSON.stringify(session))
  },

  clear: clearToken,
}
