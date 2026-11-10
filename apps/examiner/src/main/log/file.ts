import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The log on disk: one current file and a few older ones.
 *
 * Deliberately small and synchronous. The whole point of this file is to
 * still be there after the process stopped existing, and an asynchronous
 * append that was queued when the renderer took the main process down with
 * it is an append that never happened. The volume makes that affordable:
 * this app logs warnings and errors only -- a quiet session writes nothing at
 * all, and a bad one writes a few dozen lines.
 *
 * Rotation is by size rather than by day. A log that rotates daily keeps
 * seven files from a week nobody used the app, and loses the start of the one
 * session that went wrong.
 */

/** 1 MiB each, six files: roughly 6 MiB worst case, small enough to email. */
const MAX_BYTES = 1024 * 1024
const KEEP = 5

export interface LogFileOptions {
  /** Normally `<userData>/logs`. */
  readonly dir: string
  readonly name?: string
  readonly maxBytes?: number
  /** How many rotated files to keep *besides* the current one. */
  readonly keep?: number
}

export class LogFile {
  readonly #dir: string
  readonly #name: string
  readonly #maxBytes: number
  readonly #keep: number
  #size: number

  constructor({ dir, name = 'examiner.log', maxBytes = MAX_BYTES, keep = KEEP }: LogFileOptions) {
    this.#dir = dir
    this.#name = name
    this.#maxBytes = maxBytes
    this.#keep = keep

    mkdirSync(dir, { recursive: true })
    this.#size = existsSync(this.path) ? statSync(this.path).size : 0
  }

  get dir(): string {
    return this.#dir
  }

  get path(): string {
    return join(this.#dir, this.#name)
  }

  /** `examiner.log` -> `examiner.3.log`. */
  #rotated(n: number): string {
    const dot = this.#name.lastIndexOf('.')
    const stem = dot === -1 ? this.#name : this.#name.slice(0, dot)
    const ext = dot === -1 ? '' : this.#name.slice(dot)
    return join(this.#dir, `${stem}.${n}${ext}`)
  }

  /**
   * Oldest first, current last -- reading order, which is what an export
   * wants. A file that is missing is skipped rather than reported: rotation
   * leaves gaps on a machine where someone deleted one by hand.
   */
  files(): string[] {
    const found: string[] = []
    for (let n = this.#keep; n >= 1; n -= 1) {
      const path = this.#rotated(n)
      if (existsSync(path)) found.push(path)
    }
    if (existsSync(this.path)) found.push(this.path)
    return found
  }

  /**
   * Appends one line, rotating first if this one would not fit.
   *
   * Never throws. A logger that can take the app down when the disk is full
   * has made the failure it was there to record strictly worse.
   */
  append(line: string): void {
    const text = `${line}\n`
    const bytes = Buffer.byteLength(text)

    try {
      if (this.#size > 0 && this.#size + bytes > this.#maxBytes) this.#rotate()
      appendFileSync(this.path, text)
      this.#size += bytes
    } catch {
      // Read-only profile, full disk, a virus scanner holding the handle.
      // There is nowhere left to report this to.
    }
  }

  #rotate(): void {
    const oldest = this.#rotated(this.#keep)
    if (existsSync(oldest)) unlinkSync(oldest)

    for (let n = this.#keep - 1; n >= 1; n -= 1) {
      const from = this.#rotated(n)
      if (existsSync(from)) renameSync(from, this.#rotated(n + 1))
    }

    renameSync(this.path, this.#rotated(1))
    this.#size = 0
  }

  /** Everything on disk, oldest first, with a separator naming each file. */
  read(): string {
    return this.files()
      .map((path) => {
        try {
          return `----- ${path}\n${readFileSync(path, 'utf8')}`
        } catch (err) {
          return `----- ${path}\n[could not be read: ${String(err)}]\n`
        }
      })
      .join('\n')
  }

  /** Test seam, and the thing an examiner would want after a support call. */
  clear(): void {
    for (const path of this.files()) {
      try {
        unlinkSync(path)
      } catch {
        // Held open by something else; the next append will overwrite it.
      }
    }
    writeFileSync(this.path, '')
    this.#size = 0
  }
}
