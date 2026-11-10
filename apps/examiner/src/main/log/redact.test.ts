import { describe, expect, it } from 'vitest'

import { format, redact, REDACTED } from './redact'

/**
 * The rules that decide what leaves an examiner's laptop.
 *
 * Tested closely because this is the one file whose bugs are invisible: a
 * scrubber that quietly stops matching still returns a string, the log still
 * looks like a log, and the first person to notice is whoever reads an
 * address they should not have.
 */

describe('redact', () => {
  describe('addresses', () => {
    it('keeps the first letter and the domain', () => {
      expect(redact('signed in asvinth@corestrat.ai on this device')).toBe(
        'signed in a***@corestrat.ai on this device',
      )
    })

    it('masks every address on a line, not just the first', () => {
      expect(redact('from alice@a.in to bob@b.in')).toBe('from a***@a.in to b***@b.in')
    })

    it('keeps the domain, because that is the part support needs', () => {
      // Which school, not which teacher.
      expect(redact('priya.sharma+spellbee@dps.edu.in')).toContain('@dps.edu.in')
      expect(redact('priya.sharma+spellbee@dps.edu.in')).not.toContain('sharma')
    })
  })

  describe('windows paths', () => {
    it('replaces the profile name', () => {
      expect(redact('reading C:\\Users\\asvin\\AppData\\Roaming\\app\\examiner.db')).toBe(
        'reading C:\\Users\\<user>\\AppData\\Roaming\\app\\examiner.db',
      )
    })

    it('leaves the rest of the path alone, which is the useful half', () => {
      const out = redact('C:\\Users\\Priya Sharma\\AppData\\Roaming\\x')
      expect(out).toContain('AppData\\Roaming\\x')
      expect(out).not.toContain('Priya')
    })
  })

  describe('secrets', () => {
    it('removes a bearer token', () => {
      expect(redact('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc')).toContain(REDACTED)
      expect(redact('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc')).not.toContain('eyJ')
    })

    it('removes anything that names itself a token', () => {
      // Deliberately repeated characters rather than a realistic-looking
      // value: gitleaks scans this repo on every commit, and a convincing
      // fake token in a test about removing tokens fails the hook on its own
      // test fixture. Low entropy, same code path.
      const body = '{"access_token":"xxxxxxxxxxxx","refresh_token":"yyyyyyyyyyyy"}'
      const out = redact(body)
      expect(out).not.toContain('xxxxxxxxxxxx')
      expect(out).not.toContain('yyyyyyyyyyyy')
    })

    it('removes a labelled OTP', () => {
      expect(redact('code: 481920')).toBe(`code: ${REDACTED}`)
    })
  })

  describe('what it deliberately keeps', () => {
    it('keeps session ids', () => {
      // A support conversation opens with "which session?". Scrubbing the
      // only handle on the answer makes the log unusable for its purpose.
      const id = '0f9c2a71-8e3d-4a5b-9c1e-2d6f7a8b9c0d'
      expect(redact(`session ${id} ended`)).toContain(id)
    })

    it('keeps word ids and counts', () => {
      expect(redact('asked word 42 at level 2, plays 3')).toBe('asked word 42 at level 2, plays 3')
    })

    it('leaves an ordinary message untouched', () => {
      const line = '[updater] 1.2.0 staged; installs on quit'
      expect(redact(line)).toBe(line)
    })
  })
})

describe('format', () => {
  it('keeps an error stack, which is the part worth having', () => {
    const err = new Error('it broke')
    const out = format(err)
    expect(out).toContain('it broke')
    expect(out).toContain('redact.test')
  })

  it('scrubs inside an error', () => {
    expect(format(new Error('could not reach alice@school.in'))).toContain('a***@school.in')
  })

  it('serialises objects', () => {
    expect(format({ level: 2, scope: 'both' })).toBe('{"level":2,"scope":"both"}')
  })

  it('survives something that cannot be serialised', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(format(circular)).toBe('[unserialisable object]')
  })

  it('survives a getter that throws', () => {
    const hostile = {
      get boom() {
        throw new Error('no')
      },
    }
    expect(format(hostile)).toBe('[unserialisable object]')
  })
})
