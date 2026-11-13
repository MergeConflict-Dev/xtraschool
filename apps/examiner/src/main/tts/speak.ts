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
 * word that will not speak — every path returns null and the renderer logs
 * a reason. There is no second voice to fall back to: Piper speaks every
 * word or nothing does, which is why EX-017's pre-flight has to be able to
 * prove the path works before a session starts. A thrown error here would
 * surface on the stage with a child waiting.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { cleanPhrase } from '../../shared/tts'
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

/** Where spoken phrases live, away from the words the sync engine owns. */
const PHRASE_DIR = 'phrases'

/**
 * Speak a phrase that is not a word on the list (EX-017's pre-flight).
 *
 * Separate from `readOrSpeak` because the two are asked different
 * questions. That one is given a word id and consults the `audio` table,
 * whose primary key is a foreign key into `words` — there is nowhere in it
 * to put a clip that belongs to no word, which is exactly why passing a
 * made-up id to it could never work.
 *
 * Cached on disk by the hash of the text, so pressing the pre-flight's play
 * button four times synthesises once. No database row: nothing else needs
 * to find these, and a table whose rows nothing cleans up is a table that
 * grows forever.
 */
export async function speakPhrase(
  piper: Piper,
  directory: string,
  text: unknown,
): Promise<CachedAudio | null> {
  const phrase = cleanPhrase(text)
  if (phrase === null) {
    console.warn('[tts] phrase refused: empty, too long, or not a string')
    return null
  }

  const key = createHash('sha256').update(phrase).digest('hex')
  const folder = join(directory, PHRASE_DIR)
  const target = join(folder, `${key.slice(0, 16)}.wav`)

  // Already spoken once on this machine.
  try {
    return { bytes: await readFile(target), hash: key }
  } catch {
    // Not cached yet, which is the normal first time.
  }

  if (!piper.available) {
    console.warn(`[tts] "${phrase}": Piper is not installed; run fetch:piper`)
    return null
  }

  const spoken = await piper.say(phrase)
  if (!spoken) {
    console.warn(`[tts] "${phrase}": Piper produced nothing`)
    return null
  }

  try {
    const bytes = await readFile(spoken)
    await mkdir(folder, { recursive: true })
    // Written beside and renamed, like every other write here: a
    // half-written file that something already points at plays as silence.
    const temp = `${target}.part`
    await writeFile(temp, bytes)
    await rename(temp, target)
    return { bytes, hash: key }
  } catch (err) {
    console.warn(`[tts] "${phrase}": could not cache the clip`, err)
    return null
  }
}
