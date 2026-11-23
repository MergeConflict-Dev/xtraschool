import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SyncDelta, SyncWord } from '../api/sync-contract'
import { closeDatabase, openDatabase } from '../db'
import type { Database as Db } from '../db'
import {
  adoptPortal,
  applyDelta,
  readLastSyncedAt,
  readVersion,
  resetWords,
  wordsNeedingAudio,
} from './apply'
import { DOWNLOAD_CONCURRENCY, audioPath, downloadAll, downloadOne, pruneAudio } from './audio'
import { SyncService, type SyncDeps } from './index'
import type { SyncProgress } from '../../shared/sync'

/**
 * Applying a delta, and keeping the audio honest.
 *
 * The engine's failure modes are all quiet ones. A page applied without its
 * version bump means the next sync asks for changes after a version it never
 * received, and those words are gone until somebody reinstalls. A truncated
 * MP3 is not silence -- it plays half a word and stops, in front of a room
 * of children. Neither shows up as an error anywhere.
 */

let dir: string
let db: Db

const NOW = '2026-11-11T09:00:00.000Z'

function word(overrides: Partial<SyncWord> = {}): SyncWord {
  return {
    id: 'w-1',
    word: 'atlas',
    meaning: 'A book of maps.',
    level: 1,
    class_number: 5,
    scope: 'both',
    version: 1,
    audio_url: null,
    audio_hash: null,
    updated_at: NOW,
    ...overrides,
  }
}

function delta(overrides: Partial<SyncDelta> = {}): SyncDelta {
  return { words: [], deleted: [], server_version: 1, has_more: false, ...overrides }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-sync-'))
  db = openDatabase({ file: join(dir, 'examiner.db') })
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

function rows(): { id: string; word: string; deleted_at: string | null; version: number }[] {
  return db.prepare(`SELECT id, word, deleted_at, version FROM words ORDER BY id`).all() as never
}

describe('applying a delta', () => {
  it('inserts a word and records the version', () => {
    const counts = applyDelta(db, delta({ words: [word()], server_version: 7 }), NOW)
    expect(counts).toEqual({ added: 1, updated: 0, deleted: 0 })
    expect(readVersion(db)).toBe(7)
    expect(rows()[0]).toMatchObject({ id: 'w-1', word: 'atlas', deleted_at: null })
  })

  it('stores the class the word belongs to', () => {
    // Regression. The class shipped in the payload before this column
    // existed locally, so a laptop that synced in between kept every word
    // at class null -- which reads as "never asked" and empties every
    // session. The delta is version-keyed, so those rows are never resent
    // and the damage is silent until somebody opens session setup.
    applyDelta(db, delta({ words: [word({ class_number: 4 })] }), NOW)

    const row = db.prepare(`SELECT class_number FROM words WHERE id = 'w-1'`).get() as {
      class_number: number | null
    }
    expect(row.class_number).toBe(4)
  })

  it('keeps a word the portal has not given a class', () => {
    applyDelta(db, delta({ words: [word({ class_number: null })] }), NOW)

    const row = db.prepare(`SELECT class_number FROM words WHERE id = 'w-1'`).get() as {
      class_number: number | null
    }
    expect(row.class_number).toBeNull()
  })

  it('updates the class when the portal changes it', () => {
    applyDelta(db, delta({ words: [word({ class_number: null })] }), NOW)
    applyDelta(db, delta({ words: [word({ class_number: 2, version: 2 })] }), NOW)

    const row = db.prepare(`SELECT class_number FROM words WHERE id = 'w-1'`).get() as {
      class_number: number | null
    }
    expect(row.class_number).toBe(2)
  })

  it('updates a word it already has', () => {
    applyDelta(db, delta({ words: [word()] }), NOW)
    const counts = applyDelta(
      db,
      delta({ words: [word({ word: 'atlases', version: 9 })], server_version: 9 }),
      NOW,
    )
    expect(counts).toEqual({ added: 0, updated: 1, deleted: 0 })
    expect(rows()[0]?.word).toBe('atlases')
  })

  it('withdraws a word by id without removing the row', () => {
    // The row stays because a finished session still refers to it, and
    // session_words denormalises the text so the record cannot change.
    applyDelta(db, delta({ words: [word()] }), NOW)
    const counts = applyDelta(db, delta({ deleted: ['w-1'], server_version: 4 }), NOW)
    expect(counts.deleted).toBe(1)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]?.deleted_at).toBe(NOW)
  })

  it('does not count a withdrawal it had already applied', () => {
    // A delta may repeat a deletion, and telling an examiner "3 words
    // removed" when they lost none erodes trust in the rest of the message.
    applyDelta(db, delta({ words: [word()] }), NOW)
    applyDelta(db, delta({ deleted: ['w-1'] }), NOW)
    expect(applyDelta(db, delta({ deleted: ['w-1'] }), NOW).deleted).toBe(0)
  })

  it('brings a withdrawn word back when the portal sends it again', () => {
    // The portal can un-withdraw one, and an examiner whose copy stayed
    // deleted would be drawing from a smaller pool than everybody else.
    applyDelta(db, delta({ words: [word()] }), NOW)
    applyDelta(db, delta({ deleted: ['w-1'] }), NOW)
    applyDelta(db, delta({ words: [word({ version: 11 })], server_version: 11 }), NOW)
    expect(rows()[0]?.deleted_at).toBeNull()
  })

  it('takes the version from the page, not from the words', () => {
    // A page of nothing but deletions has no word versions to take a
    // maximum of, and resuming from 0 would re-fetch the entire list.
    applyDelta(db, delta({ deleted: ['nothing-here'], server_version: 31 }), NOW)
    expect(readVersion(db)).toBe(31)
  })

  it('writes the words and the version in one transaction', () => {
    // The failure this prevents: a page applied whose version did not land,
    // so the next sync asks for changes after a version it never received
    // and those words are gone until somebody reinstalls.
    const broken = delta({
      words: [word(), word({ id: 'w-2', level: 9 as never })],
      server_version: 5,
    })
    expect(() => applyDelta(db, broken, NOW)).toThrow()
    expect(rows()).toHaveLength(0)
    expect(readVersion(db)).toBe(0)
  })

  it('records when it last synced', () => {
    expect(readLastSyncedAt(db)).toBeNull()
    applyDelta(db, delta({ words: [word()] }), NOW)
    expect(readLastSyncedAt(db)).toBe(NOW)
  })

  it('starts from zero on a database that has never synced', () => {
    expect(readVersion(db)).toBe(0)
  })

  it('treats a nonsense stored version as never synced', () => {
    // Slow and correct. Guessing a number would be fast and wrong.
    db.prepare(`INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?)`).run(
      'words_version',
      'not a number',
      NOW,
    )
    expect(readVersion(db)).toBe(0)
  })
})

describe('resetting', () => {
  it('clears the words and the version', () => {
    applyDelta(db, delta({ words: [word()], server_version: 12 }), NOW)
    resetWords(db, NOW)
    expect(rows()).toHaveLength(0)
    expect(readVersion(db)).toBe(0)
  })
})

describe('the portal the list came from', () => {
  const STAGING = 'https://staging.example/api'
  const PRODUCTION = 'https://live.example/api'

  it('stamps an empty database without throwing anything away', () => {
    expect(adoptPortal(db, STAGING, NOW)).toBe(false)
    expect(rows()).toHaveLength(0)
  })

  it('leaves the list alone when the portal has not moved', () => {
    adoptPortal(db, STAGING, NOW)
    applyDelta(db, delta({ words: [word()], server_version: 12 }), NOW)

    expect(adoptPortal(db, STAGING, NOW)).toBe(false)
    expect(rows()).toHaveLength(1)
    expect(readVersion(db)).toBe(12)
  })

  it('drops the list when the portal changes', () => {
    // The real case: a build pointed at staging is replaced by one pointed
    // at production. Sync is a delta, so staging's words are never
    // mentioned again and would otherwise stay for ever -- mixed into
    // production's list and indistinguishable from it on screen.
    adoptPortal(db, STAGING, NOW)
    applyDelta(db, delta({ words: [word()], server_version: 12 }), NOW)

    expect(adoptPortal(db, PRODUCTION, NOW)).toBe(true)
    expect(rows()).toHaveLength(0)
    // The cursor goes with the words. Left at 12, the next sync would ask
    // the new portal for changes since a version that means nothing there,
    // and everything below it would simply never arrive.
    expect(readVersion(db)).toBe(0)
  })

  it('drops a list that predates the stamp', () => {
    // An installed app upgrading into this build has words and no stamp.
    // They came from a portal nobody recorded, and assuming it was this one
    // is the bug this exists to prevent.
    applyDelta(db, delta({ words: [word()], server_version: 12 }), NOW)

    expect(adoptPortal(db, STAGING, NOW)).toBe(true)
    expect(rows()).toHaveLength(0)
  })

  it('remembers across calls, so it only drops once', () => {
    applyDelta(db, delta({ words: [word()], server_version: 12 }), NOW)
    adoptPortal(db, STAGING, NOW)

    applyDelta(db, delta({ words: [word()], server_version: 20 }), NOW)
    expect(adoptPortal(db, STAGING, NOW)).toBe(false)
    expect(rows()).toHaveLength(1)
  })

  it('does not care about surrounding whitespace', () => {
    adoptPortal(db, STAGING, NOW)
    expect(adoptPortal(db, `  ${STAGING}  `, NOW)).toBe(false)
  })
})

describe('which words still need audio', () => {
  it('lists a word whose audio has never been fetched', () => {
    applyDelta(
      db,
      delta({ words: [word({ audio_url: 'https://a/1.mp3', audio_hash: 'a'.repeat(64) })] }),
      NOW,
    )
    expect(wordsNeedingAudio(db).map((w) => w.id)).toEqual(['w-1'])
  })

  it('ignores a word with no audio on the portal either', () => {
    applyDelta(db, delta({ words: [word()] }), NOW)
    expect(wordsNeedingAudio(db)).toEqual([])
  })

  it('ignores a word whose file is already the right one', () => {
    const hash = 'a'.repeat(64)
    applyDelta(
      db,
      delta({ words: [word({ audio_url: 'https://a/1.mp3', audio_hash: hash })] }),
      NOW,
    )
    db.prepare(
      `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
       VALUES (?,'indian',?,?,?,?)`,
    ).run('w-1', 'x.mp3', 10, hash, NOW)
    expect(wordsNeedingAudio(db)).toEqual([])
  })

  it('lists a word whose audio was regenerated', () => {
    // The hash moved, so the cached file is the old clip. Playing it would
    // say the right word in the wrong recording, which nobody would notice.
    applyDelta(
      db,
      delta({ words: [word({ audio_url: 'https://a/1.mp3', audio_hash: 'b'.repeat(64) })] }),
      NOW,
    )
    db.prepare(
      `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
       VALUES (?,'indian',?,?,?,?)`,
    ).run('w-1', 'x.mp3', 10, 'a'.repeat(64), NOW)
    expect(wordsNeedingAudio(db).map((w) => w.id)).toEqual(['w-1'])
  })

  it('ignores a withdrawn word', () => {
    applyDelta(
      db,
      delta({ words: [word({ audio_url: 'https://a/1.mp3', audio_hash: 'a'.repeat(64) })] }),
      NOW,
    )
    applyDelta(db, delta({ deleted: ['w-1'] }), NOW)
    expect(wordsNeedingAudio(db)).toEqual([])
  })
})

describe('downloading audio', () => {
  const BYTES = Buffer.from('a tiny mp3 stand-in')
  // sha256 of BYTES, computed the same way the downloader does.
  const HASH = createHash('sha256').update(BYTES).digest('hex')

  function respond(body: Buffer, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => String(body.byteLength) },
      arrayBuffer: () =>
        Promise.resolve(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)),
    } as unknown as Response
  }

  /**
   * A word that exists in `words` before its audio is fetched.
   *
   * `audio.word_id` references it, so a download for a word the database has
   * never seen fails on the foreign key -- which is right, and which no real
   * sync does: the delta is applied first and the audio pass reads back from
   * the table.
   */
  function audioWord(overrides: Partial<SyncWord> = {}): SyncWord {
    const row = word({ audio_url: 'https://portal/a.mp3', audio_hash: HASH, ...overrides })
    applyDelta(db, delta({ words: [row], server_version: row.version }), NOW)
    return row
  }

  it('stores a file whose hash matches and records it', async () => {
    const fetchLike = vi.fn(() => Promise.resolve(respond(BYTES)))
    const ok = await downloadOne(db, join(dir, 'audio'), audioWord(), fetchLike, NOW)

    expect(ok).toBe(true)
    const row = db.prepare(`SELECT path, bytes, sha256 FROM audio`).get() as {
      path: string
      bytes: number
      sha256: string
    }
    expect(row.sha256).toBe(HASH)
    expect(row.bytes).toBe(BYTES.byteLength)
    expect(readFileSync(join(dir, 'audio', row.path))).toEqual(BYTES)
  })

  it('refuses a file whose hash does not match', async () => {
    // Not silence: a truncated clip plays half a word and stops, in front of
    // a room of children, and nothing about it looks wrong on disk.
    const fetchLike = vi.fn(() => Promise.resolve(respond(Buffer.from('different bytes'))))
    const ok = await downloadOne(db, join(dir, 'audio'), audioWord(), fetchLike, NOW)

    expect(ok).toBe(false)
    expect(db.prepare(`SELECT count(*) n FROM audio`).get()).toEqual({ n: 0 })
    // Fetched once, not three times: the bytes arrived intact and are the
    // wrong bytes, so retrying the same URL fetches the same wrong file.
    expect(fetchLike).toHaveBeenCalledTimes(1)
  })

  it('retries a network failure and keeps the file it finally gets', async () => {
    vi.useFakeTimers()
    let calls = 0
    const fetchLike = vi.fn(() => {
      calls += 1
      if (calls < 3) return Promise.reject(new Error('ECONNRESET'))
      return Promise.resolve(respond(BYTES))
    })

    const pending = downloadOne(db, join(dir, 'audio'), audioWord(), fetchLike, NOW)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await pending).toBe(true)
    expect(calls).toBe(3)
    vi.useRealTimers()
  })

  it('gives up after three attempts without failing the sync', async () => {
    vi.useFakeTimers()
    const fetchLike = vi.fn(() => Promise.reject(new Error('ECONNRESET')))

    const pending = downloadOne(db, join(dir, 'audio'), audioWord(), fetchLike, NOW)
    await vi.advanceTimersByTimeAsync(10_000)
    // False, not a throw. An examiner with the word list and no audio can
    // still run a session through the fallback voice; one whose sync aborted
    // on the third MP3 has neither.
    expect(await pending).toBe(false)
    expect(fetchLike).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  it('refuses an empty response', async () => {
    vi.useFakeTimers()
    const fetchLike = vi.fn(() => Promise.resolve(respond(Buffer.alloc(0))))
    const pending = downloadOne(db, join(dir, 'audio'), audioWord(), fetchLike, NOW)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toBe(false)
    vi.useRealTimers()
  })

  it('refuses a file far larger than a word', async () => {
    vi.useFakeTimers()
    const huge = {
      ok: true,
      status: 200,
      headers: { get: () => String(50 * 1024 * 1024) },
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    } as unknown as Response
    const pending = downloadOne(
      db,
      join(dir, 'audio'),
      audioWord(),
      () => Promise.resolve(huge),
      NOW,
    )
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toBe(false)
    vi.useRealTimers()
  })

  it('leaves no .part file behind on success', async () => {
    // Replacing by rename is atomic on NTFS, so the folder holds one
    // complete file or the other and never half of each.
    await downloadOne(
      db,
      join(dir, 'audio'),
      audioWord(),
      () => Promise.resolve(respond(BYTES)),
      NOW,
    )
    expect(readdirSync(join(dir, 'audio')).filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it('names the file after the hash, so regenerated audio is a new file', () => {
    expect(audioPath('w-1', 'a'.repeat(64))).not.toBe(audioPath('w-1', 'b'.repeat(64)))
  })

  it('reports progress for each word', async () => {
    const seen: [number, number][] = []
    await downloadAll(
      db,
      join(dir, 'audio'),
      [audioWord(), audioWord({ id: 'w-2', audio_url: 'https://portal/b.mp3' })],
      () => Promise.resolve(respond(BYTES)),
      NOW,
      (done, total) => seen.push([done, total]),
    )
    expect(seen).toEqual([
      [1, 2],
      [2, 2],
    ])
  })

  it('counts what it got and what it did not', async () => {
    let calls = 0
    const result = await downloadAll(
      db,
      join(dir, 'audio'),
      [
        audioWord(),
        audioWord({ id: 'w-2', audio_url: 'https://portal/b.mp3', audio_hash: 'c'.repeat(64) }),
      ],
      () => {
        calls += 1
        return Promise.resolve(respond(BYTES))
      },
      NOW,
    )
    expect(result).toEqual({ downloaded: 1, failed: 1 })
    expect(calls).toBe(2)
  })
})

describe('pruning audio', () => {
  it('removes a file no row points at', async () => {
    // Regenerated audio leaves the old file behind, and over a season that
    // is a folder that only grows.
    const audioDir = join(dir, 'audio')
    const bytes = Buffer.from('x')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const row = word({ audio_url: 'https://a/1.mp3', audio_hash: hash })
    applyDelta(db, delta({ words: [row] }), NOW)

    await downloadOne(
      db,
      audioDir,
      row,
      () =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => '1' },
          arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0, 1)),
        } as unknown as Response),
      NOW,
    )

    writeFileSync(join(audioDir, 'orphan.mp3'), 'stale')
    writeFileSync(join(audioDir, 'interrupted.part'), 'half')

    expect(pruneAudio(db, audioDir)).toBe(2)
    expect(readdirSync(audioDir).some((n) => n === 'orphan.mp3')).toBe(false)
  })

  it('does nothing when the folder does not exist yet', () => {
    // The normal state of a machine that has synced words but no audio.
    expect(pruneAudio(db, join(dir, 'never-made'))).toBe(0)
  })

  it('leaves files it does not recognise alone', () => {
    const audioDir = join(dir, 'audio')
    mkdirSync(audioDir, { recursive: true })
    writeFileSync(join(audioDir, 'notes.txt'), 'someone put this here')
    expect(pruneAudio(db, audioDir)).toBe(0)
    expect(readdirSync(audioDir)).toContain('notes.txt')
  })
})

describe('the database the engine writes to', () => {
  it('is the same one the exam engine draws its pool from', () => {
    // Not a separate store kept in step by hand: a synced word has to be
    // drawable in the next session without anything copying it across.
    applyDelta(db, delta({ words: [word()] }), NOW)
    const direct = new Database(join(dir, 'examiner.db'), { readonly: true })
    const found = direct.prepare(`SELECT word FROM words WHERE deleted_at IS NULL`).get()
    direct.close()
    expect(found).toEqual({ word: 'atlas' })
  })
})

/**
 * The engine loop, which is where the two halves meet.
 *
 * These are ordering tests, and ordering is the whole defect they cover. A
 * recording's URL is signed on the portal by its own round trip to IAM and
 * lives fifteen minutes. Fetching every recording after the last page -- the
 * obvious reading of "words first, then audio" -- works on a list of ten and
 * cannot work on a list of twelve thousand, because by the time the first
 * download starts the first page's URLs are a quarter of an hour stale.
 * Nothing about that shows up in a unit test of either half on its own.
 */
describe('the sync engine', () => {
  const BODY = Buffer.from('a tiny mp3 stand-in')
  const DIGEST = createHash('sha256').update(BODY).digest('hex')

  function reply(body: Buffer): Response {
    return {
      ok: true,
      status: 200,
      headers: { get: () => String(body.byteLength) },
      arrayBuffer: () =>
        Promise.resolve(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)),
    } as unknown as Response
  }

  function spoken(id: string, version: number, file: string): SyncWord {
    return word({ id, version, audio_url: `https://portal/${file}`, audio_hash: DIGEST })
  }

  /**
   * A portal that hands out the given pages in order, and one trace of every
   * request it received -- API calls and MP3 fetches in the same list, in
   * the order they happened, because how the two interleave is the thing
   * under test.
   */
  function engine(pages: SyncDelta[], pending = 0) {
    const trace: string[] = []
    const seen: SyncProgress[] = []
    let next = 0

    const auth = {
      authed: (path: string) => {
        if (path.includes('/sync/status')) {
          trace.push('status')
          return Promise.resolve({ has_updates: true, pending, server_version: 999 })
        }
        trace.push(`delta:${/since=(\d+)/.exec(path)?.[1] ?? '?'}`)
        const page = pages[next]
        next += 1
        return Promise.resolve(page ?? delta({ server_version: 999 }))
      },
    } as unknown as SyncDeps['auth']

    const service = new SyncService({
      db,
      auth,
      userDataDir: dir,
      fetch: (url: string) => {
        trace.push(`mp3:${url.replace('https://portal/', '')}`)
        return Promise.resolve(reply(BODY))
      },
      now: () => new Date(NOW),
      onProgress: (p) => seen.push({ ...p }),
      sessionRunning: () => false,
      deviceId: 'device-1',
    })

    return { service, trace, seen }
  }

  it("fetches a page's recordings before asking for the next page", async () => {
    // The regression. Reverse this and the trace becomes
    // delta,delta,mp3,mp3 -- which is the shape that let every URL expire
    // before it was spent.
    const { service, trace } = engine([
      delta({ words: [spoken('w-1', 10, 'a.mp3')], server_version: 10, has_more: true }),
      delta({ words: [spoken('w-2', 20, 'b.mp3')], server_version: 20, has_more: false }),
    ])

    const outcome = await service.sync()

    expect(outcome.ok).toBe(true)
    expect(trace).toEqual(['status', 'delta:0', 'mp3:a.mp3', 'delta:10', 'mp3:b.mp3'])
  })

  it('asks for the page again when a word is still missing its recording', async () => {
    // The laptop this shipped to: the words landed, the recordings did not,
    // and those rows hold URLs that expired long ago. Their versions are
    // below the version the machine now holds, so no future delta will ever
    // mention them again -- without this, the recordings simply never
    // arrive, and the app reports "already up to date" for ever.
    applyDelta(db, delta({ words: [spoken('w-1', 5, 'a.mp3')], server_version: 50 }), NOW)
    expect(wordsNeedingAudio(db)).toHaveLength(1)

    const { service, trace } = engine([
      // Nothing new: the machine is at the portal's newest version.
      delta({ server_version: 50, has_more: false }),
      // The re-read, handed a URL that still works.
      delta({ words: [spoken('w-1', 5, 'a.mp3')], server_version: 50, has_more: false }),
    ])

    await service.sync()

    // From version 4: one below the earliest word still wanting audio, so
    // the page carrying it is included rather than skipped.
    expect(trace).toEqual(['status', 'delta:50', 'delta:4', 'mp3:a.mp3'])
    expect(wordsNeedingAudio(db)).toHaveLength(0)
  })

  it('does not re-read for ever when a recording cannot be fetched', async () => {
    // A word the portal will not serve must cost one extra sweep, not a
    // laptop that pages until somebody closes it.
    applyDelta(db, delta({ words: [spoken('w-1', 5, 'a.mp3')], server_version: 50 }), NOW)

    const trace: string[] = []
    const service = new SyncService({
      db,
      auth: {
        authed: (path: string) => {
          if (path.includes('/sync/status')) {
            return Promise.resolve({ has_updates: false, pending: 0, server_version: 50 })
          }
          trace.push(`delta:${/since=(\d+)/.exec(path)?.[1] ?? '?'}`)
          return Promise.resolve(delta({ server_version: 50, has_more: false }))
        },
      } as unknown as SyncDeps['auth'],
      userDataDir: dir,
      fetch: () => Promise.resolve({ ok: false, status: 403 } as unknown as Response),
      now: () => new Date(NOW),
      onProgress: () => undefined,
      sessionRunning: () => false,
      deviceId: 'device-1',
    })

    const outcome = await service.sync()

    expect(outcome.ok).toBe(true)
    expect(trace).toEqual(['delta:50', 'delta:4'])
  })

  it('reports both counts, and takes the word total from the status poll', async () => {
    const { service, seen } = engine(
      [delta({ words: [spoken('w-1', 10, 'a.mp3')], server_version: 10, has_more: false })],
      1,
    )

    await service.sync()

    // The ceiling is known before the first page, so the bar is a real
    // percentage from the start rather than a stripe that resolves at the end.
    expect(seen.some((p) => p.wordsTotal === 1)).toBe(true)

    const last = seen.at(-1)
    expect(last).toMatchObject({ phase: 'done', words: 1, audio: 1, audioTotal: 1 })
  })
})

describe('fetching recordings several at a time', () => {
  const BODY = Buffer.from('a tiny mp3 stand-in')
  const DIGEST = createHash('sha256').update(BODY).digest('hex')

  function reply(body: Buffer): Response {
    return {
      ok: true,
      status: 200,
      headers: { get: () => String(body.byteLength) },
      arrayBuffer: () =>
        Promise.resolve(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)),
    } as unknown as Response
  }

  function speakable(count: number): SyncWord[] {
    const words = Array.from({ length: count }, (_, n) =>
      word({
        id: `w-${n}`,
        version: n + 1,
        audio_url: `https://portal/${n}.mp3`,
        audio_hash: DIGEST,
      }),
    )
    for (const row of words) {
      applyDelta(db, delta({ words: [row], server_version: row.version }), NOW)
    }
    return words
  }

  it('keeps several round trips in the air at once', async () => {
    // The defect this covers is a sync that takes twenty minutes because it
    // waits for one round trip at a time. Each fetch sleeps, so doing them
    // one by one would take words x delay; the assertion is that it takes
    // markedly less, which is only possible with several in flight.
    const words = speakable(24)
    const delay = 20

    let inFlight = 0
    let peak = 0
    const slow = () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      return new Promise<Response>((resolve) =>
        setTimeout(() => {
          inFlight -= 1
          resolve(reply(BODY))
        }, delay),
      )
    }

    const started = Date.now()
    const result = await downloadAll(db, join(dir, 'audio'), words, slow, NOW)
    const took = Date.now() - started

    expect(result).toEqual({ downloaded: 24, failed: 0 })
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(DOWNLOAD_CONCURRENCY)
    // 24 words at 20ms each is 480ms serially, against roughly 80ms six at
    // a time. Generous, because a loaded CI machine times poorly.
    expect(took).toBeLessThan((words.length * delay) / 2)
  })

  it('counts every word exactly once, and only upward', async () => {
    // Concurrency's own failure: a progress count that jumps about, repeats
    // a number or skips one, which is what an examiner reads as "stuck".
    const words = speakable(20)
    const seen: number[] = []

    await downloadAll(
      db,
      join(dir, 'audio'),
      words,
      () => Promise.resolve(reply(BODY)),
      NOW,
      (done) => seen.push(done),
    )

    expect(seen).toEqual(Array.from({ length: 20 }, (_, n) => n + 1))
  })

  it('does not start more workers than there are words', async () => {
    const words = speakable(2)
    let calls = 0

    await downloadAll(
      db,
      join(dir, 'audio'),
      words,
      () => {
        calls += 1
        return Promise.resolve(reply(BODY))
      },
      NOW,
    )

    expect(calls).toBe(2)
  })
})
