import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { forSynthesis, keyFor, PIPELINE, Piper, VOICE } from './piper'

/**
 * Speaking a word locally.
 *
 * These run against the real binary when `pnpm fetch:piper` has put one in
 * `resources/`, and skip when it has not — a checkout without the 85 MB of
 * binaries must still be able to run the suite. The behaviour that matters
 * when it is absent (fall back, never throw) is tested either way, because
 * that is the path a fresh clone and a broken install both take.
 */

const RESOURCES = join(import.meta.dirname, '..', '..', '..', 'resources', 'piper')
const haveBinary = existsSync(join(RESOURCES, 'piper', 'piper.exe'))

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'es-piper-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('the cache key', () => {
  it('covers the voice as well as the text', () => {
    // The flaw in the original Cloud TTS design was hashing text alone:
    // changing the voice regenerated nothing, so a list ended up half in one
    // voice and half in another with nothing on screen explaining it.
    expect(keyFor('atlas')).not.toBe(keyFor('beacon'))
    expect(VOICE).toContain('en_GB')
  })

  it('is stable for the same word', () => {
    expect(keyFor('atlas')).toBe(keyFor('atlas'))
  })

  it('moves when the processing after Piper moves', () => {
    // The trap this exists to close. Padding and levelling change what is
    // heard but not what is said, so without the pipeline in the key a
    // laptop that already cached a word plays the old recording for ever
    // -- and reinstalling does not help, because an installer deliberately
    // leaves the user data folder alone.
    //
    // Pinned against the key as it stood before the padding and levelling
    // landed, so raising PIPELINE without this failing is not possible.
    const beforePipeline = createHash('sha256')
      .update(
        `${VOICE}
${forSynthesis('atlas')}`,
      )
      .digest('hex')
      .slice(0, 32)

    expect(PIPELINE).toBeGreaterThanOrEqual(2)
    expect(keyFor('atlas')).not.toBe(beforePipeline)
  })
})

describe('clearing the cache', () => {
  it('removes the recordings and reports how many', async () => {
    const piper = new Piper({ resources: join(dir, 'nothing'), audioDir: dir })
    writeFileSync(join(dir, `${keyFor('atlas')}.wav`), 'a')
    writeFileSync(join(dir, `${keyFor('beacon')}.wav`), 'b')

    await expect(piper.clearCache()).resolves.toBe(2)
    expect(existsSync(join(dir, `${keyFor('atlas')}.wav`))).toBe(false)
  })

  it('leaves everything that is not a recording alone', async () => {
    // The audio folder is also where the portal's .mp3 downloads land, and
    // pruneAudio owns those. Two sweepers deleting each other's files is
    // how a word goes silent for a reason nobody can reconstruct.
    const piper = new Piper({ resources: join(dir, 'nothing'), audioDir: dir })
    writeFileSync(join(dir, 'kept.mp3'), 'm')
    writeFileSync(join(dir, `${keyFor('atlas')}.wav`), 'a')

    await expect(piper.clearCache()).resolves.toBe(1)
    expect(existsSync(join(dir, 'kept.mp3'))).toBe(true)
  })

  it('is fine on a machine that has never spoken a word', async () => {
    const piper = new Piper({ resources: dir, audioDir: join(dir, 'never-made') })
    await expect(piper.clearCache()).resolves.toBe(0)
  })
})

describe('what Piper is told to say', () => {
  it('ends the word with a full stop', () => {
    // A bare word gives the model no sentence-final context and it clips
    // the last phoneme: ELEPHANT came out as "elepan". The stop is worth
    // 152 ms of sound that was not being generated at all.
    expect(forSynthesis('ELEPHANT')).toBe('ELEPHANT.')
  })

  it('does not add a second one', () => {
    expect(forSynthesis('ELEPHANT.')).toBe('ELEPHANT.')
    expect(forSynthesis('why?')).toBe('why?')
  })

  it('trims first, because Excel cells carry trailing spaces', () => {
    expect(forSynthesis('  candle  ')).toBe('candle.')
  })

  it('changed every cache key, which is what makes a clipped word respeak', () => {
    // The old key was the bare word. Nothing in the audio cache would ever
    // have regenerated if the key had stayed the same while the audio
    // behind it changed.
    expect(keyFor('atlas')).toBe(keyFor('atlas.'))
    expect(keyFor('atlas')).not.toBe(keyFor('atlas,'))
  })
})

describe('when Piper is not installed', () => {
  it('reports itself unavailable rather than throwing', () => {
    const piper = new Piper({ resources: join(dir, 'nothing'), audioDir: dir })
    expect(piper.available).toBe(false)
  })

  it('answers null so the caller falls back to the system voice', async () => {
    // The whole failure policy: no audio is a degraded word, not a dead
    // session. A throw here would reach the stage with a child waiting.
    const piper = new Piper({ resources: join(dir, 'nothing'), audioDir: dir })
    await expect(piper.say('atlas')).resolves.toBeNull()
  })

  it('says nothing for an empty word', async () => {
    const piper = new Piper({ resources: join(dir, 'nothing'), audioDir: dir })
    await expect(piper.say('   ')).resolves.toBeNull()
  })
})

describe.skipIf(!haveBinary)('with the real binary', () => {
  it('speaks a word and writes a wav', async () => {
    const piper = new Piper({ resources: RESOURCES, audioDir: dir })
    const path = await piper.say('Supernatural')

    expect(path).not.toBeNull()
    expect(existsSync(path!)).toBe(true)
    const bytes = await piper.read('Supernatural')
    // RIFF header, then real samples rather than an empty file.
    expect(bytes!.subarray(0, 4).toString()).toBe('RIFF')
    expect(bytes!.length).toBeGreaterThan(10_000)

    piper.stop()
  }, 30_000)

  it('serves the second ask from the cache', async () => {
    const piper = new Piper({ resources: RESOURCES, audioDir: dir })
    const first = await piper.say('Telescope')
    const second = await piper.say('Telescope')

    expect(second).toBe(first)
    piper.stop()
  }, 30_000)

  it('keeps one process for many words', async () => {
    // The reason this class exists. Loading the model costs ~287 ms and a
    // word costs ~30 ms, so a process per word would be ten times the work.
    const piper = new Piper({ resources: RESOURCES, audioDir: dir })
    const words = ['atlas', 'beacon', 'candle', 'dolphin']

    const started = Date.now()
    const paths = await Promise.all(words.map((w) => piper.say(w)))
    const elapsed = Date.now() - started

    expect(paths.every((p) => p !== null)).toBe(true)
    expect(new Set(paths).size).toBe(words.length)
    // Four cold spawns would be ~1.3 s. Generous, because CI is slow.
    expect(elapsed).toBeLessThan(4_000)

    piper.stop()
  }, 30_000)

  it('does not pile up listeners on the long-lived process', async () => {
    // One process serves the whole session, so a word that finishes
    // normally has to take its unused error and exit handlers with it. It
    // did not: a real run logged "MaxListenersExceededWarning: 11 error
    // listeners" after eleven words, and a contest asks hundreds. The
    // warning was the visible part; the growing array was the leak.
    //
    // Asserted on the warning Node itself raises rather than by reaching
    // into the private child: the warning is the symptom that was observed,
    // and a test that reads a private field would pass even if the limit
    // moved.
    const warnings: string[] = []
    const onWarning = (warning: Error) => warnings.push(warning.name)
    process.on('warning', onWarning)

    try {
      const piper = new Piper({ resources: RESOURCES, audioDir: dir })
      // Comfortably past Node's default limit of ten.
      for (let index = 0; index < 14; index += 1) {
        await piper.say(`word${index}`)
      }
      piper.stop()
    } finally {
      process.off('warning', onWarning)
    }

    expect(warnings).not.toContain('MaxListenersExceededWarning')
  }, 60_000)

  it('treats a padded word as the same word', async () => {
    // Word lists arrive from Excel, and Excel cells carry trailing spaces.
    // Two cache entries for one word would be invisible and would double the
    // work on every list imported that way.
    const piper = new Piper({ resources: RESOURCES, audioDir: dir })
    const bare = await piper.say('candle')
    const padded = await piper.say('  candle  ')

    expect(padded).toBe(bare)
    piper.stop()
  }, 30_000)

  it('forgets a word so a changed meaning can be respoken', async () => {
    const piper = new Piper({ resources: RESOURCES, audioDir: dir })
    const path = await piper.say('atlas')
    expect(existsSync(path!)).toBe(true)

    await piper.forget('atlas')
    expect(existsSync(path!)).toBe(false)

    piper.stop()
  }, 30_000)
})
