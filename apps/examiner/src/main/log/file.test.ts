import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { LogFile } from './file'

/**
 * The log on disk.
 *
 * Rotation is the part that fails silently: it either keeps nothing, and the
 * crash you wanted is already gone, or it keeps everything, and an examiner's
 * laptop quietly fills up over a season.
 */

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'examiner-log-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('LogFile', () => {
  it('creates the folder it was pointed at', () => {
    const nested = join(dir, 'a', 'b', 'logs')
    new LogFile({ dir: nested })
    expect(existsSync(nested)).toBe(true)
  })

  it('appends lines in order', () => {
    const file = new LogFile({ dir })
    file.append('one')
    file.append('two')
    expect(readFileSync(file.path, 'utf8')).toBe('one\ntwo\n')
  })

  it('rotates when the next line would not fit', () => {
    const file = new LogFile({ dir, maxBytes: 20, keep: 2 })
    file.append('aaaaaaaaaa') // 11 bytes
    file.append('bbbbbbbbbb') // would be 22, so rotate first
    expect(readFileSync(join(dir, 'examiner.1.log'), 'utf8')).toBe('aaaaaaaaaa\n')
    expect(readFileSync(file.path, 'utf8')).toBe('bbbbbbbbbb\n')
  })

  it('shifts older files down and drops the oldest', () => {
    const file = new LogFile({ dir, maxBytes: 5, keep: 2 })
    file.append('one')
    file.append('two')
    file.append('three')
    file.append('four')

    // keep: 2 means examiner.log plus .1 and .2, and nothing else.
    expect(existsSync(join(dir, 'examiner.1.log'))).toBe(true)
    expect(existsSync(join(dir, 'examiner.2.log'))).toBe(true)
    expect(existsSync(join(dir, 'examiner.3.log'))).toBe(false)
    expect(readFileSync(file.path, 'utf8')).toBe('four\n')
  })

  it('never rotates a line that is simply longer than the limit', () => {
    // Otherwise one long stack trace rotates the file away on every append
    // and the log ends up holding nothing but the trace's last line.
    const file = new LogFile({ dir, maxBytes: 10, keep: 2 })
    const long = 'x'.repeat(200)
    file.append(long)
    expect(readFileSync(file.path, 'utf8')).toBe(`${long}\n`)
    expect(existsSync(join(dir, 'examiner.1.log'))).toBe(false)
  })

  it('picks up the size of a file that is already there', () => {
    writeFileSync(join(dir, 'examiner.log'), 'x'.repeat(30))
    const file = new LogFile({ dir, maxBytes: 20, keep: 2 })
    file.append('new')
    // The existing 30 bytes already exceed the limit, so this rotates.
    expect(existsSync(join(dir, 'examiner.1.log'))).toBe(true)
    expect(readFileSync(file.path, 'utf8')).toBe('new\n')
  })

  describe('read', () => {
    it('returns every file, oldest first', () => {
      const file = new LogFile({ dir, maxBytes: 12, keep: 3 })
      file.append('one')
      file.append('two')
      file.append('three')

      const out = file.read()
      expect(out.indexOf('one')).toBeLessThan(out.indexOf('two'))
      expect(out.indexOf('two')).toBeLessThan(out.indexOf('three'))
    })

    it('names each file it concatenated', () => {
      const file = new LogFile({ dir })
      file.append('hello')
      expect(file.read()).toContain('examiner.log')
    })

    it('is empty rather than throwing when nothing has been written', () => {
      const file = new LogFile({ dir })
      expect(file.read()).toBe('')
    })
  })

  describe('files', () => {
    it('lists oldest first with the current file last', () => {
      const file = new LogFile({ dir, maxBytes: 5, keep: 3 })
      file.append('one')
      file.append('two')
      expect(file.files().map((p) => p.split(/[\\/]/).pop())).toEqual([
        'examiner.1.log',
        'examiner.log',
      ])
    })

    it('skips a gap left by someone deleting a file by hand', () => {
      const file = new LogFile({ dir, maxBytes: 5, keep: 3 })
      file.append('one')
      file.append('two')
      file.append('three')
      rmSync(join(dir, 'examiner.1.log'))
      expect(file.files()).toHaveLength(2)
    })
  })

  it('does not throw when the folder is taken away underneath it', () => {
    // Read-only profile, roaming profile sync, an antivirus quarantine. A
    // logger that can take the app down has made the failure it exists to
    // record strictly worse.
    const file = new LogFile({ dir })
    file.append('before')
    rmSync(dir, { recursive: true, force: true })
    expect(() => file.append('after')).not.toThrow()
  })
})
