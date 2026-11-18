/**
 * What happens to a Piper .wav between generation and the hall.
 *
 * Two faults, both acoustic, both measured on 2026-11-17 against
 * `en_GB-alan-medium`. Neither is a reading fault: the model says the right
 * phonemes, and these are about whether the room hears them.
 *
 * **The start is swallowed.** Piper leaves almost no silence in front of a
 * bare word -- 46 ms at the median, and 9 ms for CACOPHONY. Playback does
 * not begin at a sample boundary with a device already running, so the
 * first phoneme is gone before the speakers are. 200 ms of lead-in costs a
 * fifth of a second nobody notices and removes the fault entirely.
 *
 * **One word is louder than the next.** The spread across a word list was
 * 5.2 dB, which across a hall is one word clear and the next asked twice.
 * Normalising to a target RMS closes it to 0.4 dB.
 *
 * Peak normalisation would do nothing here, and that is worth stating
 * because it is the obvious thing to reach for: every Piper file already
 * peaks at exactly 1.000. The loudness that differs is the *average*, so
 * the average is what gets corrected.
 *
 * The end of the word is fixed elsewhere, and differently -- a clipped
 * final phoneme is not quiet, it is absent, and no gain restores a sound
 * that was never synthesised. That one is `forSynthesis` adding a full
 * stop, in piper.ts.
 */

/** Silence in front of the word, in milliseconds. */
export const LEAD_IN_MS = 200

/**
 * The loudness every word is brought to, as RMS of the full-scale range.
 *
 * 0.23 is roughly where Piper's own louder words already sit, so the common
 * case is a small correction rather than a wholesale rewrite of the signal.
 */
export const TARGET_RMS = 0.23

/**
 * Where the soft knee starts and where it stops.
 *
 * A quiet word needs a lot of gain, and gain pushes its own peaks past
 * full scale. Hard clipping there is audible as a buzz on exactly the
 * loudest syllable -- the stressed one, the one that matters. Above the
 * knee the curve bends instead, and can never reach the ceiling.
 */
const KNEE = 0.85
const CEILING = 0.97

/**
 * The most a word may be amplified.
 *
 * Without it, a file that is silent but for a click gets multiplied until
 * the click is the word. Six times is far more than any real word needs.
 */
const MAX_GAIN = 6

export interface WavInfo {
  channels: number
  sampleRate: number
  bitsPerSample: number
  /** Offset and length of the PCM payload within the file. */
  dataAt: number
  dataLength: number
}

/**
 * Read the header by walking the chunks.
 *
 * Not by fixed offsets: a RIFF file is a list of chunks and `data` is only
 * at byte 44 when nothing else was written first. Piper is consistent
 * today, but a file that is read by assumption breaks silently on the day
 * the encoder adds a LIST chunk, and the symptom would be noise in a hall.
 */
export function readWav(buffer: Buffer): WavInfo | null {
  if (buffer.length < 12) return null
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return null
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') return null

  let at = 12
  let fmt: { channels: number; sampleRate: number; bitsPerSample: number } | null = null

  while (at + 8 <= buffer.length) {
    const id = buffer.toString('ascii', at, at + 4)
    const size = buffer.readUInt32LE(at + 4)
    const body = at + 8

    if (id === 'fmt ' && body + 16 <= buffer.length) {
      fmt = {
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      }
    } else if (id === 'data' && fmt) {
      // `size` can overstate what is present when a writer was interrupted.
      const length = Math.min(size, buffer.length - body)
      return { ...fmt, dataAt: body, dataLength: length - (length % 2) }
    }

    // Chunks are word-aligned: an odd size is followed by a pad byte.
    at = body + size + (size % 2)
  }
  return null
}

/** The gain that brings `samples` to TARGET_RMS, bounded and never NaN. */
export function gainFor(samples: Int16Array): number {
  if (samples.length === 0) return 1

  let sum = 0
  for (const sample of samples) {
    const value = sample / 32768
    sum += value * value
  }
  const rms = Math.sqrt(sum / samples.length)
  // Pure silence has no loudness to correct, and dividing by it is how a
  // silent file becomes full-scale noise.
  if (rms < 1e-6) return 1
  return Math.min(TARGET_RMS / rms, MAX_GAIN)
}

/**
 * Apply gain, bending anything that would overshoot instead of clipping it.
 *
 * tanh is used for the bend because it is smooth at the knee -- the curve
 * and its slope both match there, so nothing is audible at the join -- and
 * because it approaches the ceiling without ever reaching it, which makes
 * the output bounded by construction rather than by a final clamp that
 * would itself be a clip.
 */
export function applyGain(samples: Int16Array, gain: number): Int16Array {
  const out = new Int16Array(samples.length)
  const span = CEILING - KNEE

  for (let i = 0; i < samples.length; i += 1) {
    const value = (samples[i]! / 32768) * gain
    const magnitude = Math.abs(value)
    const shaped =
      magnitude <= KNEE ? magnitude : KNEE + span * Math.tanh((magnitude - KNEE) / span)
    const signed = Math.sign(value) * shaped
    // -32768 is representable and 32767 is the positive limit; rounding
    // without this clamp can produce 32768 and wrap to a full-scale click.
    out[i] = Math.max(-32768, Math.min(32767, Math.round(signed * 32768)))
  }
  return out
}

/**
 * Pad the front and even out the loudness.
 *
 * Returns the input untouched if it is not 16-bit PCM this understands. A
 * word that plays slightly wrong is better than a word that does not play:
 * every path in the speaking code ends in "no audio" rather than an error,
 * and this one keeps that promise.
 */
export function polish(buffer: Buffer): Buffer {
  const info = readWav(buffer)
  if (!info || info.bitsPerSample !== 16 || info.dataLength === 0) return buffer

  const samples = new Int16Array(info.dataLength / 2)
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = buffer.readInt16LE(info.dataAt + i * 2)
  }

  const loud = applyGain(samples, gainFor(samples))

  const padFrames = Math.round((info.sampleRate * LEAD_IN_MS) / 1000)
  const padSamples = padFrames * info.channels
  const body = Buffer.alloc((padSamples + loud.length) * 2)
  for (let i = 0; i < loud.length; i += 1) {
    body.writeInt16LE(loud[i]!, (padSamples + i) * 2)
  }

  // Rebuilt rather than patched: the data chunk grew, so the RIFF size and
  // the data size both move, and a file whose header disagrees with its
  // body is the kind of thing that plays as a burst of noise.
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + body.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(info.channels, 22)
  header.writeUInt32LE(info.sampleRate, 24)
  header.writeUInt32LE((info.sampleRate * info.channels * 16) / 8, 28)
  header.writeUInt16LE((info.channels * 16) / 8, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(body.length, 40)

  return Buffer.concat([header, body])
}
