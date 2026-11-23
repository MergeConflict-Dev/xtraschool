import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeDatabase, openDatabase, type Database } from '../db'
import type { Piper } from './piper'
import { readOrSpeak, speakPhrase } from './speak'

/**
 * Speaking a word into the cache the sync engine already owns.
 *
 * Piper itself is tested in piper.test.ts against the real binary; these use
 * a stub, because what matters here is the bookkeeping: that a spoken word
 * is recorded so it is never spoken twice, that a word nobody has is not
 * invented, and that every failure ends as "no audio" rather than as an
 * exception reaching the stage.
 */

let dir: string
let db: Database
const NOW = '2026-11-13T09:00:00.000Z'

/** The stub and its spy. Returned together so a test asserts on the spy
 *  rather than reading `piper.say`, which is an unbound method. */
function stubPiper(say?: (text: string) => Promise<string | null>) {
  const spy = vi.fn(
    say ??
      ((text: string) => {
        // Stand in for Piper: write a plausible wav where it would.
        const path = join(dir, `${text}.wav`)
        writeFileSync(path, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2048, 7)]))
        return Promise.resolve(path)
      }),
  )
  return { piper: { available: true, say: spy } as unknown as Piper, say: spy }
}

function addWord(id: string, word: string) {
  db.prepare(
    `INSERT INTO words (id, level, scope, word, version, updated_at)
     VALUES (?, 1, 'both', ?, 1, '2026-11-08T10:00:00Z')`,
  ).run(id, word)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-speak-'))
  db = openDatabase({ file: join(dir, 'examiner.db') })
})

afterEach(() => {
  closeDatabase(db)
  rmSync(dir, { recursive: true, force: true })
})

describe('readOrSpeak', () => {
  it('speaks a word that has no audio yet', async () => {
    addWord('w-1', 'atlas')
    const { piper, say } = stubPiper()

    const audio = await readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)

    expect(audio).not.toBeNull()
    expect(audio!.bytes.length).toBeGreaterThan(0)
    expect(say).toHaveBeenCalledWith('atlas')
  })

  it('records it, so the same word is never spoken twice', async () => {
    // The point of writing into the audio table rather than keeping Piper's
    // own file: a word asked in three sessions costs one synthesis.
    addWord('w-1', 'atlas')
    const { piper, say } = stubPiper()

    await readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)
    await readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)

    expect(say).toHaveBeenCalledTimes(1)
    const row = db.prepare(`SELECT path, bytes, sha256 FROM audio WHERE word_id = 'w-1'`).get() as {
      path: string
      bytes: number
      sha256: string
    }
    expect(row.bytes).toBeGreaterThan(0)
    expect(existsSync(join(dir, row.path))).toBe(true)
  })

  it('answers null for a word this machine does not have', async () => {
    const { piper, say } = stubPiper()

    await expect(readOrSpeak(db, piper, dir, 'missing', 'british', () => NOW)).resolves.toBeNull()
    expect(say).not.toHaveBeenCalled()
  })

  it('does not speak a withdrawn word', async () => {
    // It stays in the table for the sessions that already asked it, but the
    // portal has taken it out of the list and it must not be read aloud.
    addWord('w-1', 'obsolete')
    db.prepare(`UPDATE words SET deleted_at = ? WHERE id = 'w-1'`).run(NOW)
    const { piper, say } = stubPiper()

    await expect(readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)).resolves.toBeNull()
    expect(say).not.toHaveBeenCalled()
  })

  it('answers null when Piper cannot speak, rather than throwing', async () => {
    // The failure policy. A throw here reaches the stage with a child
    // waiting; null means the system voice reads the word instead.
    addWord('w-1', 'atlas')
    const { piper } = stubPiper(() => Promise.resolve(null))

    await expect(readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)).resolves.toBeNull()
  })

  it('survives a synthesis that produces an unreadable file', async () => {
    addWord('w-1', 'atlas')
    const { piper } = stubPiper(() => Promise.resolve(join(dir, 'does-not-exist.wav')))

    await expect(readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)).resolves.toBeNull()
    // Nothing recorded, so the next attempt tries again rather than serving
    // a row that points at nothing.
    const row = db.prepare(`SELECT count(*) AS n FROM audio`).get() as { n: number }
    expect(row.n).toBe(0)
  })
})

describe('speakPhrase', () => {
  /**
   * The pre-flight's sound check (EX-017).
   *
   * It exists because `readOrSpeak` cannot answer for it: that takes a word
   * id and looks it up, and the phrase belongs to no word. The pre-flight
   * used to call it anyway, with an id of 'preflight-test', so the check
   * could never tick on any machine — found by running the app rather than
   * by any test, because the screen's double answered whatever it was
   * asked.
   */
  it('speaks a phrase that is not on the word list', async () => {
    const { piper, say } = stubPiper()

    const spoken = await speakPhrase(piper, dir, 'magnificent')

    expect(spoken).not.toBeNull()
    expect(say).toHaveBeenCalledWith('magnificent')
    expect(spoken?.bytes.byteLength).toBeGreaterThan(0)
  })

  it('does not need the word to exist', async () => {
    // The whole point: no row is added, and none is looked for.
    const { piper } = stubPiper()
    await expect(speakPhrase(piper, dir, 'nothing here has this')).resolves.not.toBeNull()
  })

  it('speaks once and serves the rest from disk', async () => {
    const { piper, say } = stubPiper()

    await speakPhrase(piper, dir, 'magnificent')
    await speakPhrase(piper, dir, 'magnificent')
    await speakPhrase(piper, dir, 'magnificent')

    // Pressing the pre-flight's play button four times is one synthesis.
    expect(say).toHaveBeenCalledTimes(1)
  })

  it('keeps phrases out of the audio table', async () => {
    // `audio.word_id` is a foreign key into `words`; a phrase has no word
    // to point at, which is why this path writes a file and nothing else.
    const { piper } = stubPiper()
    await speakPhrase(piper, dir, 'magnificent')

    const rows = db.prepare(`SELECT COUNT(*) AS n FROM audio`).get() as { n: number }
    expect(rows.n).toBe(0)
  })

  it('reports no audio when Piper is missing, rather than throwing', async () => {
    // Which is the state of a checkout that has not run fetch:piper, and
    // the state the pre-flight exists to make visible.
    const piper = { available: false, say: vi.fn() } as unknown as Piper

    await expect(speakPhrase(piper, dir, 'magnificent')).resolves.toBeNull()
  })

  it.each([
    ['', 'empty'],
    ['   ', 'only spaces'],
    [42, 'not a string'],
    [null, 'null'],
    ['x'.repeat(200), 'too long'],
  ])('refuses %s text (%s)', async (text, _why) => {
    const { piper, say } = stubPiper()

    await expect(speakPhrase(piper, dir, text)).resolves.toBeNull()
    expect(say).not.toHaveBeenCalled()
  })

  it('flattens a newline rather than letting it end the phrase early', async () => {
    // Piper reads one line from stdin. A newline would speak half of this
    // and leave the rest to be read as the next request.
    const { piper, say } = stubPiper()

    await speakPhrase(piper, dir, 'one\ntwo')

    expect(say).toHaveBeenCalledWith('one two')
  })
})

describe('two voices', () => {
  /**
   * The examiner picks British or Indian on the stage. British is Piper,
   * here; Indian is downloaded. Asked for a voice this machine does not
   * have, one word is spoken in the other and the caller is told so.
   */

  function addIndian(id: string, bytes = Buffer.from('ID3 pretend-mp3')) {
    const name = `${id}-indian.mp3`
    writeFileSync(join(dir, name), bytes)
    db.prepare(
      `INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
       VALUES (?, 'indian', ?, ?, ?, ?)`,
    ).run(id, name, bytes.byteLength, createHash('sha256').update(bytes).digest('hex'), NOW)
    return bytes
  }

  it('serves the Indian recording when it is there', async () => {
    addWord('w-1', 'elephant')
    const bytes = addIndian('w-1')
    const { piper, say } = stubPiper()

    const got = await readOrSpeak(db, piper, dir, 'w-1', 'indian', () => NOW)

    expect(got?.voice).toBe('indian')
    expect(Buffer.from(got!.bytes)).toEqual(bytes)
    expect(say).not.toHaveBeenCalled()
  })

  it('falls back to Piper for a word with no Indian recording', async () => {
    addWord('w-1', 'nefarious')
    const { piper, say } = stubPiper()

    const got = await readOrSpeak(db, piper, dir, 'w-1', 'indian', () => NOW)

    expect(say).toHaveBeenCalledWith('nefarious')
    expect(got?.voice).toBe('british')
    expect(got?.fellBack).toBe(true)
  })

  it('hands back audio the player can actually decode', async () => {
    // Found in use on 2026-11-23: the fallback logged that it was speaking
    // in British and the stage then played nothing at all, with
    // "no supported source". Whatever comes back has to BE the wav.
    addWord('w-1', 'nefarious')
    const { piper } = stubPiper()

    const got = await readOrSpeak(db, piper, dir, 'w-1', 'indian', () => NOW)

    expect(got).not.toBeNull()
    expect(got!.bytes.byteLength).toBeGreaterThan(0)
    expect(Buffer.from(got!.bytes.subarray(0, 4)).toString()).toBe('RIFF')
  })

  it('keeps both recordings, so switching back does not respeak', async () => {
    addWord('w-1', 'elephant')
    addIndian('w-1')
    const { piper, say } = stubPiper()

    await readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)
    expect(say).toHaveBeenCalledOnce()

    const indian = await readOrSpeak(db, piper, dir, 'w-1', 'indian', () => NOW)
    expect(indian?.voice).toBe('indian')
    // Still once: the British one it just made did not displace the Indian
    // one, which is what the voice column in `audio` exists for.
    expect(say).toHaveBeenCalledOnce()
  })

  it('does not claim a fallback when British was what was asked for', async () => {
    addWord('w-1', 'elephant')
    const { piper } = stubPiper()

    const got = await readOrSpeak(db, piper, dir, 'w-1', 'british', () => NOW)
    expect(got?.fellBack).toBeFalsy()
  })
})
