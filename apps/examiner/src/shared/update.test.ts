import { describe, expect, it } from 'vitest'

import { canInstall, refusalMessage, type UpdateReady } from './update'

/**
 * The rule that matters is the refusal, not the permission.
 *
 * Installing quits the app. Everything else here is bookkeeping; the one
 * case worth a test is an examiner mid-session, because that is the failure
 * the whole arrangement exists to prevent.
 */
const waiting: UpdateReady = { version: '0.1.7', readyAt: '2026-11-28T15:00:00.000Z' }

describe('whether an update may be installed', () => {
  it('refuses while a session is running', () => {
    expect(canInstall(waiting, true)).toEqual({ ok: false, reason: 'session-running' })
  })

  it('allows it when nothing is running', () => {
    expect(canInstall(waiting, false)).toEqual({ ok: true })
  })

  it('refuses when nothing has been downloaded', () => {
    expect(canInstall(null, false)).toEqual({ ok: false, reason: 'nothing-to-install' })
  })

  // A session running and nothing downloaded is not a contradiction -- the
  // app can be mid-session having never found an update -- and the answer
  // has to be a refusal either way rather than a crash on the null.
  it('refuses when there is both no update and a session', () => {
    expect(canInstall(null, true).ok).toBe(false)
  })

  it('tells the examiner the update is not lost when it refuses', () => {
    // The sentence has one job: stop an examiner concluding the update
    // failed and going looking for it. It must say the install still
    // happens.
    expect(refusalMessage('session-running')).toMatch(/installs by itself when you close the app/)
  })
})
