import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { portalBaseUrl } from './config'

const electron = vi.hoisted(() => ({ app: { isPackaged: false } }))

vi.mock('electron', () => electron)

/**
 * Where a packaged app looks for the portal.
 *
 * Worth testing in its own right because every wrong answer here produces an
 * installer that builds, installs, opens, and then cannot sign anybody in --
 * a failure that only appears on somebody else's machine, after the release
 * has been sent out.
 */
describe('portalBaseUrl', () => {
  const previous = process.env.EXAMINER_PORTAL_URL

  beforeEach(() => {
    delete process.env.EXAMINER_PORTAL_URL
    electron.app.isPackaged = false
    vi.stubGlobal('__BAKED_PORTAL_URL__', undefined)
  })

  afterEach(() => {
    if (previous === undefined) delete process.env.EXAMINER_PORTAL_URL
    else process.env.EXAMINER_PORTAL_URL = previous
    vi.unstubAllGlobals()
  })

  it('uses the local stand-in in development', () => {
    expect(portalBaseUrl()).toBe('http://127.0.0.1:8787')
  })

  it('falls back to the baked address once packaged', () => {
    electron.app.isPackaged = true
    vi.stubGlobal('__BAKED_PORTAL_URL__', 'https://staging.example/')

    expect(portalBaseUrl()).toBe('https://staging.example/')
  })

  it('does not leak the development default into a packaged build', () => {
    // The whole point of the empty string: a packaged app that was built
    // without an address must fail as "not configured", not quietly try to
    // reach a port on the examiner's own machine.
    electron.app.isPackaged = true

    expect(portalBaseUrl()).toBe('')
  })

  it('lets the environment override a baked address', () => {
    // This is how a pilot machine is pointed somewhere else without cutting
    // a new installer, so it has to win even when one was baked in.
    electron.app.isPackaged = true
    vi.stubGlobal('__BAKED_PORTAL_URL__', 'https://staging.example')
    process.env.EXAMINER_PORTAL_URL = 'https://pilot.example'

    expect(portalBaseUrl()).toBe('https://pilot.example')
  })

  it('ignores an override that is only whitespace', () => {
    electron.app.isPackaged = true
    vi.stubGlobal('__BAKED_PORTAL_URL__', 'https://staging.example')
    process.env.EXAMINER_PORTAL_URL = '   '

    expect(portalBaseUrl()).toBe('https://staging.example')
  })
})
