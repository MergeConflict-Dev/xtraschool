import { describe, expect, it } from 'vitest'

import { applyGain, gainFor, LEAD_IN_MS, polish, readWav, TARGET_RMS } from './wav'

/**
 * The two audio faults, in tests.
 *
 * Both were found by measurement rather than by ear, and both are checked
 * the same way: a word that is padded is *longer*, and a word that is
 * levelled has a different RMS. Neither is a thing anyone can assert by
 * listening to a unit test.
 */

const RATE = 22050

function wav(samples: number[], { rate = RATE, channels = 1 } = {}): Buffer {
  const body = Buffer.alloc(samples.length * 2)
  samples.forEach((value, i) => body.writeInt16LE(value, i * 2))

  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + body.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE((rate * channels * 16) / 8, 28)
  header.writeUInt16LE((channels * 16) / 8, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(body.length, 40)
  return Buffer.concat([header, body])
}

/** A steady tone at a given fraction of full scale. */
function tone(level: number, frames = RATE): number[] {
  return Array.from({ length: frames }, (_, i) =>
    Math.round(Math.sin((i / RATE) * 2 * Math.PI * 440) * level * 32767),
  )
}

function samplesOf(buffer: Buffer): Int16Array {
  const info = readWav(buffer)
  if (!info) throw new Error('not a wav')
  const out = new Int16Array(info.dataLength / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = buffer.readInt16LE(info.dataAt + i * 2)
  return out
}

function rmsOf(samples: Int16Array): number {
  let sum = 0
  for (const s of samples) sum += (s / 32768) ** 2
  return Math.sqrt(sum / samples.length)
}

describe('reading the header', () => {
  it('finds the data chunk', () => {
    const info = readWav(wav([1, 2, 3, 4]))
    expect(info).toMatchObject({ channels: 1, sampleRate: RATE, bitsPerSample: 16, dataLength: 8 })
  })

  it('walks past a chunk it does not know', () => {
    // A LIST chunk before the data is legal, and reading by fixed offsets
    // would take its bytes for audio -- which is noise, in a hall.
    const base = wav([100, -100])
    const list = Buffer.alloc(8 + 4)
    list.write('LIST', 0, 'ascii')
    list.writeUInt32LE(4, 4)
    const withList = Buffer.concat([base.subarray(0, 36), list, base.subarray(36)])
    withList.writeUInt32LE(withList.length - 8, 4)

    const info = readWav(withList)
    expect(info?.dataLength).toBe(4)
    expect(withList.readInt16LE(info!.dataAt)).toBe(100)
  })

  it('survives a truncated file rather than reading past the end', () => {
    const cut = wav([1, 2, 3, 4]).subarray(0, 46)
    expect(readWav(cut)?.dataLength).toBe(2)
  })

  it('refuses something that is not a wav at all', () => {
    expect(readWav(Buffer.from('not audio'))).toBeNull()
  })
})

describe('levelling', () => {
  it('lifts a quiet word towards the target', () => {
    const quiet = new Int16Array(tone(0.05))
    expect(gainFor(quiet)).toBeGreaterThan(1)
    expect(rmsOf(applyGain(quiet, gainFor(quiet)))).toBeCloseTo(TARGET_RMS, 1)
  })

  it('brings a loud word down', () => {
    const loud = new Int16Array(tone(0.9))
    expect(gainFor(loud)).toBeLessThan(1)
    expect(rmsOf(applyGain(loud, gainFor(loud)))).toBeCloseTo(TARGET_RMS, 1)
  })

  it('closes the spread between two words', () => {
    // The fault as reported: one word clear, the next asked twice. Measured
    // at 5.2 dB across a list; this is that measurement in miniature.
    const a = new Int16Array(tone(0.08))
    const b = new Int16Array(tone(0.45))
    const before = Math.abs(20 * Math.log10(rmsOf(a) / rmsOf(b)))
    const after = Math.abs(
      20 * Math.log10(rmsOf(applyGain(a, gainFor(a))) / rmsOf(applyGain(b, gainFor(b)))),
    )
    expect(before).toBeGreaterThan(5)
    expect(after).toBeLessThan(1)
  })

  it('never clips, however much gain is asked for', () => {
    // The knee is the point: a stressed syllable pushed past full scale
    // buzzes, and it is the syllable that matters most.
    const loudest = applyGain(new Int16Array(tone(0.2)), 6)
    for (const sample of loudest) expect(Math.abs(sample)).toBeLessThanOrEqual(0.97 * 32768)
  })

  it('leaves silence silent instead of amplifying it into noise', () => {
    const silence = new Int16Array(100)
    expect(gainFor(silence)).toBe(1)
    expect([...applyGain(silence, gainFor(silence))].every((s) => s === 0)).toBe(true)
  })

  it('will not amplify a near-silent file without limit', () => {
    expect(gainFor(new Int16Array(tone(0.0005)))).toBeLessThanOrEqual(6)
  })
})

describe('the lead-in', () => {
  it('puts silence in front of the word', () => {
    // CACOPHONY's first phoneme started 9 ms in and was lost to the start
    // of playback. 200 ms is the fix.
    const out = polish(wav(tone(0.3)))
    const samples = samplesOf(out)
    const expected = Math.round((RATE * LEAD_IN_MS) / 1000)

    expect(samples.length).toBe(expected + RATE)
    for (let i = 0; i < expected; i += 1) expect(samples[i]).toBe(0)
    expect(samples.slice(expected).some((s) => s !== 0)).toBe(true)
  })

  it('scales the padding to the file’s own rate', () => {
    const out = polish(wav(tone(0.3, 8000), { rate: 8000 }))
    expect(samplesOf(out).length).toBe(Math.round((8000 * LEAD_IN_MS) / 1000) + 8000)
  })

  it('keeps the header honest about the longer body', () => {
    const out = polish(wav(tone(0.3)))
    const info = readWav(out)!
    expect(out.readUInt32LE(4)).toBe(out.length - 8)
    expect(info.dataLength).toBe(out.length - info.dataAt)
  })
})

describe('polish, on the whole file', () => {
  it('does both jobs at once', () => {
    const out = polish(wav(tone(0.05)))
    const spoken = samplesOf(out).slice(Math.round((RATE * LEAD_IN_MS) / 1000))
    expect(rmsOf(spoken)).toBeCloseTo(TARGET_RMS, 1)
  })

  it('hands back anything it does not understand, untouched', () => {
    // A word that plays slightly wrong beats a word that does not play.
    const junk = Buffer.from('not audio at all')
    expect(polish(junk)).toBe(junk)
  })

  it('leaves an empty recording alone', () => {
    const empty = wav([])
    expect(polish(empty)).toBe(empty)
  })
})
