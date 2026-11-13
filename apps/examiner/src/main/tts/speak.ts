/**
 * Producing a word's audio the moment it is wanted.
 *
 * This is where Piper meets the cache the sync engine already built. The
 * portal sends no recordings, so `readAudio` finds nothing on a fresh
 * machine; rather than let every word fall through to the system voice, the
 * word is spoken here, written into the same `audio` table and directory,
 * and served from there forever after.
 *
 * **Nothing new is asked of the renderer.** It already calls
 * `audio:get`, already prefers a recording over the synthesiser, and already
 * calls `preload` for the next word while the current one is being spelled.
 * Generation hiding behind that one handler means the prefetch comes free:
 * the call that used to warm a download now warms a synthesis.
 *
 * **Failure is always "no audio".** A missing binary, a wedged process, a
 * word that will not speak — every path returns null and the renderer uses
 * the system voice. A thrown error here would surface on the stage with a
 * child waiting, and a wrong accent is better than a dead button.
 */

import { createHash } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Database } from '../db'
import { readAudio, type CachedAudio } from '../audio'
import type { Piper } from './piper'

/** Relative to the audio directory, matching sync/audio.ts's convention. */
function fileName(wordId: string, hash: string): string {
  // The hash is in the name, so a respoken word is a different file and no
  // stale copy can be served by a path that still exists. `.wav` rather
  // than `.mp3`: nothing crosses a network, so there is nothing to compress
  // for, and an encoder would be another binary to ship.
  return `${wordId}-${hash.slice(0, 16)}.wav`
}

interface WordRow {
  word: string
}

/**
 * The cached audio for a word, speaking it first if it is not there yet.
 *
 * Returns null when the word is unknown, Piper is unavailable, or synthesis
 * failed — all of which the caller treats the same way.
 */
export async function readOrSpeak(
  db: Database,
  piper: Piper,
  directory: string,
  wordId: string,
  now: () => string = () => new Date().toISOString(),
): Promise<CachedAudio | null> {
  // Already have it, and it passed its hash check.
  const cached = readAudio(db, directory, wordId)
  if (cached) return cached

  const row = db
    .prepare(`SELECT word FROM words WHERE id = ? AND deleted_at IS NULL`)
    .get(wordId) as WordRow | undefined
  if (!row) {
    console.warn(`[tts] ${wordId}: no such word on this machine`)
    return null
  }

  if (!piper.available) {
    console.warn(`[tts] ${row.word}: Piper is not installed; run fetch:piper`)
    return null
  }

  const spoken = await piper.say(row.word)
  if (!spoken) {
    console.warn(`[tts] ${row.word}: Piper produced nothing`)
    return null
  }

  try {
    const bytes = await readFile(spoken)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const relative = fileName(wordId, digest)
    const target = join(directory, relative)

    // Written beside and renamed, like the download path: a half-written
    // file that the database already points at plays as silence.
    const temp = `${target}.part`
    await writeFile(temp, bytes)
    await rename(temp, target)

    db.prepare(
      `INSERT INTO audio (word_id, path, bytes, sha256, fetched_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (word_id) DO UPDATE SET
         path = excluded.path, bytes = excluded.bytes,
         sha256 = excluded.sha256, fetched_at = excluded.fetched_at`,
    ).run(wordId, relative, bytes.byteLength, digest, now())

    return { bytes, hash: digest }
  } catch (err) {
    console.warn(`[tts] ${row.word}: could not store the spoken word: ${String(err)}`)
    return null
  }
}
