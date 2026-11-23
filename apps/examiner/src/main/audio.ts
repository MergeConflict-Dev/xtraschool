import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Database } from './db'
import type { Voice } from '../shared/voice'

/**
 * Handing a cached MP3 to the renderer (EX-011).
 *
 * The renderer has no filesystem -- that is the whole point of the sandbox
 * -- so it cannot open the file itself. Main reads it and passes the bytes
 * across, and the renderer wraps them in a blob URL for an `<audio>`
 * element. `media-src 'self' blob:` already allows that, which is why this
 * route rather than a custom protocol: a new scheme would mean widening the
 * policy, and a word's recording is a few tens of kilobytes.
 *
 * **The hash is checked on read, not only on download.** A file verified
 * when it arrived can still be wrong later: a half-finished restore from
 * backup, a sync-folder conflict copy, a disk that dropped a sector. The
 * check costs a millisecond on a file this size, and the thing it prevents
 * is half a word playing in front of a room of children -- which sounds
 * like the app working until the moment it stops.
 *
 * A file that fails is deleted from the `audio` table rather than left in
 * place. That is the only form "flag for regeneration" can take here: there
 * is no portal endpoint to report a bad recording to -- PT-039 generates
 * them and PT-042 delivers them, and neither defines a way to say "this one
 * is broken" -- but removing the row makes the next sync fetch it again,
 * where the portal's own hash decides whether the file or the copy was at
 * fault.
 */

export interface CachedAudio {
  bytes: Uint8Array
  /** For the renderer's cache key: a regenerated clip is a different hash. */
  hash: string
}

interface Row {
  path: string
  sha256: string
}

export function readAudio(
  db: Database,
  directory: string,
  wordId: string,
  voice: Voice,
): CachedAudio | null {
  const row = db
    .prepare(`SELECT path, sha256 FROM audio WHERE word_id = ? AND voice = ?`)
    .get(wordId, voice) as Row | undefined
  if (!row) return null

  const full = join(directory, row.path)
  if (!existsSync(full)) {
    // The row says we have it and the disk says otherwise. Somebody cleared
    // the folder, or a backup restored the database without the files.
    console.warn(`[audio] ${wordId}: recorded but missing from disk; will re-download`)
    forget(db, wordId, voice)
    return null
  }

  let bytes: Buffer
  try {
    bytes = readFileSync(full)
  } catch (err) {
    console.warn(`[audio] ${wordId}: could not be read: ${String(err)}`)
    forget(db, wordId, voice)
    return null
  }

  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== row.sha256) {
    console.warn(`[audio] ${wordId}: cached file does not match its hash; will re-download`)
    forget(db, wordId, voice)
    return null
  }

  return { bytes: new Uint8Array(bytes), hash: digest }
}

/**
 * Drops the cache row so the next sync fetches the file again.
 *
 * The file itself is left where it is: pruning is the sync's job and runs
 * when nothing is playing, whereas this can be called in the middle of a
 * session with the player holding a handle to it.
 */
function forget(db: Database, wordId: string, voice: Voice): void {
  db.prepare(`DELETE FROM audio WHERE word_id = ? AND voice = ?`).run(wordId, voice)
}

export { forget as forgetAudio }
