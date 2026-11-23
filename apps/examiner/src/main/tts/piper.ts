/**
 * Speaking a word on this machine (PT-039's replacement).
 *
 * The portal never records audio. Piper runs here, on the laptop, so every
 * student hears the same voice whatever Windows has installed — which is the
 * whole point: the fallback is `speechSynthesis`, and on a stock Windows
 * install that is Microsoft David reading British words in an American
 * accent.
 *
 * **One process, kept alive.** Measured on 2026-11-13: loading the model
 * costs ~287 ms and speaking a word costs ~30 ms after that. Spawning per
 * word would pay the load every time and turn 30 ms into 320. The process
 * reads one line of text per word on stdin and writes a file per line.
 *
 * It is still only 320 ms cold, which is inside the stage's three-second
 * countdown, so nothing here is load-bearing for correctness — a cold start
 * in the worst case is slower, not broken. That is deliberate: this is an
 * optimisation around a fallback, and it must never be the reason a word
 * fails to play. Every error path ends in "no audio", and the renderer then
 * speaks with the system voice.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { polish } from './wav'

/** Mirrors the voice in resources/. Part of the cache key, see `keyFor`. */
export const VOICE = 'en_GB-alan-medium'

/**
 * The version of everything done to the audio after Piper writes it.
 *
 * Bumped whenever that processing changes, because otherwise it changes
 * nothing anybody hears. The cache is a file per key, and the key is a hash
 * of the voice and the text -- neither of which moves when the padding or
 * the loudness curve does. Without this, a laptop that already said a word
 * keeps playing the old recording for ever, and no amount of reinstalling
 * helps: the cache lives in the user data folder, which an installer
 * deliberately leaves alone.
 *
 * 1 was bare Piper output. 2 adds the 200 ms lead-in and RMS normalisation.
 */
export const PIPELINE = 2

export interface PiperPaths {
  /** The directory holding `piper/piper.exe` and the .onnx model. */
  resources: string
  /** Where finished .wav files are written. The sync cache's directory. */
  audioDir: string
}

/**
 * What a word's audio is keyed on.
 *
 * The text **and** the voice. Keying on text alone was the flaw in the
 * original Cloud TTS design: changing the voice regenerated nothing, so a
 * list ended up half in one voice and half in another with nothing on screen
 * explaining it. Here a voice change simply misses the cache.
 */
export function keyFor(text: string): string {
  // Keyed on what is actually synthesised, punctuation included. When
  // `forSynthesis` changed, every existing key changed with it, which is
  // what makes a clipped recording regenerate rather than be served from
  // its old name forever.
  return createHash('sha256')
    .update(`${VOICE}\n${PIPELINE}\n${forSynthesis(text)}`)
    .digest('hex')
    .slice(0, 32)
}

/**
 * The word as Piper should be told to say it.
 *
 * A full stop, because a model handed a bare word has no sentence-final
 * context and clips the last phoneme. Measured on 2026-11-15 against
 * en_GB-alan-medium: ELEPHANT is 0.502 s bare and 0.653 s with a stop, and
 * that 152 ms is the "-nt" which was not quiet but absent. It was heard as
 * "elepan", and no amount of gain would have fixed it -- there was nothing
 * there to amplify. Compression was tried first and did nothing, for
 * exactly that reason.
 *
 * Only the synthesiser sees this. The word on the stage, in the word list
 * and in the spreadsheet is untouched.
 *
 * Left alone when it already ends in punctuation, so a word somebody typed
 * with one does not end up with two.
 */
export function forSynthesis(text: string): string {
  const trimmed = text.trim()
  return /[.!?,;:]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

export class Piper {
  readonly #paths: PiperPaths
  #process: ChildProcessWithoutNullStreams | null = null
  /** Resolves when the current line has produced its file. */
  #queue: Promise<void> = Promise.resolve()
  /** Words being spoken right now, by the file they are being written to. */
  readonly #speaking = new Map<string, Promise<string | null>>()
  #unavailable = false

  constructor(paths: PiperPaths) {
    this.#paths = paths
  }

  get exe(): string {
    return join(this.#paths.resources, 'piper', 'piper.exe')
  }

  get model(): string {
    return join(this.#paths.resources, `${VOICE}.onnx`)
  }

  /**
   * False when the binary or the model is missing, which is the normal state
   * of a checkout that has not run `pnpm fetch:piper`. Callers fall back to
   * the system voice rather than failing.
   */
  get available(): boolean {
    if (this.#unavailable) return false
    return existsSync(this.exe) && existsSync(this.model)
  }

  /**
   * Speak `text` and return the path of the .wav, or null if Piper is not
   * usable. Calls are serialised: one process, one stdin, one line at a time.
   */
  async say(text: string): Promise<string | null> {
    const trimmed = text.trim()
    if (!trimmed || !this.available) return null

    const name = `${keyFor(trimmed)}.wav`
    const target = join(this.#paths.audioDir, name)

    // A word already being spoken is awaited, not started again and not
    // answered from the disk.
    //
    // `existsSync` alone was a trap: piper creates the file, and the
    // padding and levelling then rewrite it -- and a rewrite truncates to
    // zero before it writes. A second request arriving in that window saw
    // the file exist, returned the path, and the caller read **nothing**.
    // The word was silent with "no supported source" while the finished
    // file on disk was perfectly good, which is what made it so hard to
    // place.
    //
    // React's StrictMode made two requests for the first word of a session
    // routine in development, which is why it looked like a fault in the
    // Indian voice: that is the path where nothing was cached, so every
    // word was being spoken for the first time.
    const already = this.#speaking.get(target)
    if (already) return already

    if (existsSync(target)) return target

    const run = this.#queue.then(() => this.#speak(trimmed, name, target))
    this.#speaking.set(target, run)
    void run.finally(() => {
      if (this.#speaking.get(target) === run) this.#speaking.delete(target)
    })
    // Kept unrejected so one failure does not poison every later call.
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async #speak(text: string, name: string, target: string): Promise<string | null> {
    await mkdir(this.#paths.audioDir, { recursive: true })

    const child = this.#spawn()
    if (!child) return null

    return await new Promise<string | null>((resolve) => {
      let settled = false

      // Every listener is removed on the way out, including the ones that
      // did not fire. The process is long-lived by design -- one spawn for
      // the whole session -- so a word that finishes normally leaves its
      // unused `error` and `exit` handlers attached forever. Node warns at
      // eleven of them ("MaxListenersExceededWarning"), and a contest asks
      // hundreds of words: the warning is the visible part, the quietly
      // growing array is the leak.
      const done = (value: string | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stdout.off('data', onLine)
        child.off('error', onError)
        child.off('exit', onExit)
        resolve(value)
      }

      // A word is 30 ms of work. Five seconds means the process is wedged,
      // and a stuck pipe must not hold up the stage: give up, kill it, let
      // the next call start a fresh one.
      const timer = setTimeout(() => {
        this.#kill()
        done(null)
      }, 5_000)

      // Piper's file is not the file that gets played: it is padded and
      // levelled first. Done here rather than at playback because it is the
      // cached artefact that should be correct -- processing on every play
      // would repeat the work for every replay, and a word is asked again
      // precisely when the room did not hear it the first time.
      //
      // Once, however many times it is asked for. `done` is guarded by
      // `settled`, but this is not the same guard: piper can print the path
      // across two stdout chunks, and the exit can arrive beside it, so
      // this was being entered twice for one word. Both calls then did
      // read-modify-write on the same file and one read what the other had
      // already truncated -- so the word came back as a torn wav the
      // player refused with "no supported source", while the file left on
      // disk afterwards was perfectly valid and gave nothing away.
      //
      // Found on 2026-11-23, and only ever on a word's first synthesis,
      // which is why it looked like a fault in the Indian voice: that is
      // the path where nothing was cached yet.
      let polishing: Promise<string | null> | null = null
      const finish = async (): Promise<string | null> => {
        if (!existsSync(target)) return null
        try {
          // Beside and renamed, never over the top. `writeFile` truncates
          // to zero before it writes, and anything reading the file in
          // that window gets an empty one -- which is what reached the
          // stage as a word that would not play, while the finished file
          // on disk was perfectly good. A rename cannot be caught half
          // way: a reader sees the old file or the new one.
          const polished = `${target}.part`
          await writeFile(polished, polish(await readFile(target)))
          await rename(polished, target)
        } catch {
          // The raw file is still a usable word. Silence here is the trade
          // this module makes everywhere: never fail a word over an
          // improvement to it.
        }
        return target
      }

      /** `finish`, but the work happens once however often this is called. */
      const finishOnce = (): Promise<string | null> => (polishing ??= finish())

      const onLine = (chunk: Buffer) => {
        // piper prints the output path per line it finishes.
        if (!chunk.toString().includes(name)) return
        void finishOnce().then(done, () => done(null))
      }
      const onError = () => done(null)
      const onExit = () => void finishOnce().then(done, () => done(null))

      child.stdout.on('data', onLine)
      child.on('error', onError)
      child.on('exit', onExit)

      // JSON, so a word containing a newline cannot be read as two words.
      child.stdin.write(`${JSON.stringify({ text: forSynthesis(text), output_file: target })}\n`)
    })
  }

  #spawn(): ChildProcessWithoutNullStreams | null {
    if (this.#process && !this.#process.killed) return this.#process
    if (!this.available) return null

    try {
      const child = spawn(
        this.exe,
        ['--model', this.model, '--json-input', '--output_dir', this.#paths.audioDir],
        { windowsHide: true },
      )
      child.once('exit', () => {
        if (this.#process === child) this.#process = null
      })
      child.once('error', () => {
        // A binary that will not start will not start on the next word
        // either. Stop trying, so the stage is not stalled once per word.
        this.#unavailable = true
        this.#process = null
      })
      // Piper is chatty on stderr at info level; the app's own log is
      // elsewhere and this would drown it.
      child.stderr.resume()
      this.#process = child
      return child
    } catch {
      this.#unavailable = true
      return null
    }
  }

  #kill() {
    this.#process?.kill()
    this.#process = null
  }

  /** Called when the app quits. A live child would outlive the window. */
  stop(): void {
    this.#kill()
  }

  /**
   * Throw away every recording this machine has made.
   *
   * Offered to the examiner because the cache has no other way out. A
   * recording is named for its text, so changing a word orphans its file
   * rather than replacing it, and `pruneAudio` sweeps only the .mp3 files
   * the portal used to send -- a .wav written here is never collected. Over
   * a season the folder only grows, and a word that cached badly stays bad.
   *
   * Safe at any time: the next word asked is generated again.
   */
  async clearCache(): Promise<number> {
    let names: string[]
    try {
      names = await readdir(this.#paths.audioDir)
    } catch {
      // No folder means nothing has ever been spoken on this machine.
      return 0
    }

    let removed = 0
    for (const name of names) {
      if (!name.endsWith('.wav')) continue
      try {
        await rm(join(this.#paths.audioDir, name), { force: true })
        removed += 1
      } catch {
        // Held open by the player. It will still be here next time, and the
        // count is what was actually removed.
      }
    }
    return removed
  }

  /** Remove a cached file. Used when a word's text changes in the portal. */
  async forget(text: string): Promise<void> {
    await rm(join(this.#paths.audioDir, `${keyFor(text)}.wav`), { force: true })
  }

  /** The bytes of a cached word, for the renderer to play. */
  async read(text: string): Promise<Buffer | null> {
    const path = join(this.#paths.audioDir, `${keyFor(text)}.wav`)
    return existsSync(path) ? await readFile(path) : null
  }
}
