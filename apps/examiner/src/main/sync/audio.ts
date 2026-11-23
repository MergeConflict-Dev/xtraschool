import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Database } from '../db'
import type { FetchLike } from '../api/client'
import type { SyncWord } from '../api/sync-contract'

/**
 * Downloading and verifying the cached MP3s (EX-004, played by EX-011).
 *
 * Every student in the country has to hear the same voice saying the word
 * the same way, and has to hear it with the network down. That is the whole
 * reason these files exist rather than speech synthesis, and it sets the two
 * rules here.
 *
 * **Verify before keeping.** A truncated download is not silence -- it is a
 * file that plays the first half of a word and stops, in front of a room of
 * children, and nothing about it looks wrong on disk. The portal sends a
 * SHA-256 with every word; a file whose hash does not match is discarded and
 * retried, and if it still does not match it is left absent, which EX-011
 * can at least fall back from.
 *
 * **Write beside and rename.** Replacing a file by rename is atomic on NTFS,
 * so what is in the audio folder is always one complete file or the other,
 * never half of each. Writing in place would leave a partial file after a
 * crash that passes every existence check the player makes.
 *
 * Failures here never fail the sync. An examiner with the word list and no
 * audio can still run a session through the fallback voice; an examiner
 * whose sync aborted on the third MP3 has neither.
 */

export const AUDIO_DIR = 'audio'
const ATTEMPTS = 3
/** An MP3 of one word is a few tens of kilobytes. Anything past this is not
 *  the file we asked for, and reading it to find out is the mistake. */
const MAX_BYTES = 5 * 1024 * 1024

export interface AudioProgress {
  (done: number, total: number): void
}

export interface AudioResult {
  downloaded: number
  failed: number
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Relative to the audio directory, so moving the user data folder or
 *  changing the Electron app id does not strand every file. */
export function audioPath(wordId: string, hash: string): string {
  // The hash is in the name, so regenerated audio is a different file and no
  // stale copy can be served by a path that still exists.
  return `${wordId}-${hash.slice(0, 16)}.mp3`
}

async function fetchOnce(fetchLike: FetchLike, url: string): Promise<Buffer> {
  const response = await fetchLike(url, { method: 'GET' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)

  const length = Number(response.headers.get('content-length') ?? 0)
  if (length > MAX_BYTES) throw new Error(`declared ${length} bytes`)

  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.byteLength > MAX_BYTES) throw new Error(`${bytes.byteLength} bytes`)
  if (bytes.byteLength === 0) throw new Error('empty response')
  return bytes
}

/**
 * Fetches one word's audio, verifies it, and records it.
 *
 * Returns false when it could not be stored, having already logged why. The
 * caller carries on: one missing MP3 is a word that falls back to the
 * synthesiser, not a sync that failed.
 */
export async function downloadOne(
  db: Database,
  directory: string,
  word: SyncWord,
  fetchLike: FetchLike,
  now: string,
): Promise<boolean> {
  if (!word.audio_url || !word.audio_hash) return false

  mkdirSync(directory, { recursive: true })
  const relative = audioPath(word.id, word.audio_hash)
  const target = join(directory, relative)

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const bytes = await fetchOnce(fetchLike, word.audio_url)
      const digest = sha256(bytes)
      if (digest !== word.audio_hash) {
        // Not retried as a network problem, because it is not one: the bytes
        // arrived intact and are the wrong bytes. Retrying the same URL will
        // fetch the same wrong file.
        console.warn(`[sync] ${word.word}: audio hash mismatch, discarding`)
        return false
      }

      const temp = `${target}.part`
      writeFileSync(temp, bytes)
      renameSync(temp, target)

      // 'indian': a download can only ever be the voice the portal
      // generates. Piper's output never travels, so nothing else can
      // arrive on this path.
      db.prepare(
        `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
         VALUES (?, 'indian', ?, ?, ?, ?)
         ON CONFLICT (word_id, voice) DO UPDATE SET
           path = excluded.path, bytes = excluded.bytes,
           sha256 = excluded.sha256, fetched_at = excluded.fetched_at`,
      ).run(word.id, relative, bytes.byteLength, digest, now)

      return true
    } catch (err) {
      if (attempt === ATTEMPTS) {
        console.warn(`[sync] ${word.word}: audio download failed: ${String(err)}`)
        return false
      }
      // Linear rather than exponential: three attempts a second apart covers
      // a wifi hiccup, and anything longer is an examiner watching a
      // progress bar that has stopped.
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
    }
  }
  return false
}

/**
 * How many recordings are in flight at once.
 *
 * This was one, deliberately, on the reasoning that a school's connection is
 * the constraint and parallel downloads would finish no sooner. That holds
 * when the limit is bandwidth. It does not hold here, because the limit is
 * latency: these files are a few tens of kilobytes each and a full list is
 * 12,485 of them, so the sync spends its time waiting for round trips, not
 * filling a pipe. One at a time, that is twenty minutes of waiting.
 *
 * Six, not sixty. The point is to keep several round trips in the air, which
 * the first few achieve; past that the connection does become the limit, and
 * a hall full of laptops hitting the same bucket is not something to
 * discover during a contest.
 */
export const DOWNLOAD_CONCURRENCY = 6

export async function downloadAll(
  db: Database,
  directory: string,
  words: SyncWord[],
  fetchLike: FetchLike,
  now: string,
  onProgress?: AudioProgress,
): Promise<AudioResult> {
  const result: AudioResult = { downloaded: 0, failed: 0 }

  // A shared cursor rather than slicing into batches: a batch finishes only
  // when its slowest member does, so one stalled word would idle the other
  // five until it timed out. Here a worker that finishes takes the next word
  // immediately and nothing waits on anything.
  let next = 0
  let done = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      const word = words[index]
      if (word === undefined) return

      const ok = await downloadOne(db, directory, word, fetchLike, now)
      if (ok) result.downloaded += 1
      else result.failed += 1

      // Counted on completion, so the number only ever climbs. Reporting
      // the cursor instead would run ahead of what is actually on disk.
      done += 1
      onProgress?.(done, words.length)
    }
  }

  // Every write here is better-sqlite3, which is synchronous, on one
  // JavaScript thread: these workers interleave at `await` points and never
  // actually run at the same instant, so there is no row being written
  // twice. What overlaps is the waiting, which is the whole idea.
  await Promise.all(
    Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, words.length) }, () => worker()),
  )

  return result
}

/**
 * Removes files no `audio` row points at.
 *
 * Regenerated audio leaves the old file behind -- the name carries the hash,
 * so a new clip is a new name -- and over a season that is a folder that
 * only grows. Run after a sync, never during a session.
 */
export function pruneAudio(db: Database, directory: string): number {
  const kept = new Set(
    (db.prepare(`SELECT path FROM audio`).all() as { path: string }[]).map((r) => r.path),
  )

  let removed = 0
  let entries: string[]
  try {
    entries = readdirSync(directory)
  } catch {
    // The folder does not exist until the first download, which is the
    // normal state of a machine that has synced words but no audio yet.
    return 0
  }

  for (const name of entries) {
    if (kept.has(name)) continue
    // `.part` files are interrupted downloads and are always safe to drop.
    if (!name.endsWith('.mp3') && !name.endsWith('.part')) continue
    try {
      const full = join(directory, name)
      if (statSync(full).isFile()) {
        rmSync(full)
        removed += 1
      }
    } catch {
      // Held open by the player, most likely. It will still be here next time.
    }
  }
  return removed
}
