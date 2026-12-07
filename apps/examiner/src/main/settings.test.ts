import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RequestOptions } from './api/client'
import { openDatabase, type Database } from './db'
import { allowedScopes, SETTINGS_ENDPOINT } from './settings'

/**
 * Which contests the portal allows.
 *
 * The rule under all of this: **this must never answer with nothing**. An
 * empty list is every examiner unable to start a session, and the places it
 * could come from -- a portal that cannot be reached, a row edited by hand,
 * a laptop that has never synced -- are exactly the ones where failing
 * closed would be worst.
 */

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'examiner-settings-'))
  db = openDatabase({ file: join(dir, 'test.db') })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A portal that answers with these scopes. */
function portal(scopes: unknown) {
  return vi.fn((_path: string, _options?: RequestOptions) => Promise.resolve({ scopes } as never))
}

/** A portal that cannot be reached. */
function offline() {
  return vi.fn((_path: string, _options?: RequestOptions) =>
    Promise.reject<never>(new Error('getaddrinfo ENOTFOUND')),
  )
}

describe('asking the portal', () => {
  it('asks the settings endpoint, with a GET', async () => {
    // The method is not incidental: AuthService.authed posts by default,
    // and a POST to this path is a 404 -- which reads here as "the portal
    // cannot be reached" and would leave every laptop quietly offering
    // both contests for ever. api/contract.test.ts proves it over a socket.
    const authed = portal(['state'])

    await allowedScopes({ db, authed })

    expect(authed).toHaveBeenCalledWith(SETTINGS_ENDPOINT, { method: 'GET' })
  })

  it('returns what it was told, not stale', async () => {
    const result = await allowedScopes({ db, authed: portal(['national']) })

    expect(result).toEqual({ scopes: ['national'], stale: false })
  })

  it('puts them in our order, not the portal’s', async () => {
    // So the chips are in the same order whatever came back.
    const result = await allowedScopes({ db, authed: portal(['national', 'state']) })

    expect(result.scopes).toEqual(['state', 'national'])
  })

  it('ignores a scope it does not know', async () => {
    // A portal newer than this build naming a contest it has never heard
    // of must not make the two it does know disappear.
    const result = await allowedScopes({ db, authed: portal(['state', 'district']) })

    expect(result.scopes).toEqual(['state'])
  })
})

describe('when the portal cannot be reached', () => {
  it('falls back to the last answer it gave, and says so', async () => {
    // Not for working offline. For the two seconds when an instance is
    // cold or a packet drops -- without this, a blip between two children
    // stops the evening with a room waiting.
    await allowedScopes({ db, authed: portal(['national']) })

    const result = await allowedScopes({ db, authed: offline() })

    expect(result).toEqual({ scopes: ['national'], stale: true })
  })

  it('allows both when it has never had an answer', async () => {
    // A laptop that has never reached the portal has to be able to run a
    // contest. This is what the app did before the setting existed.
    const result = await allowedScopes({ db, authed: offline() })

    expect(result).toEqual({ scopes: ['state', 'national'], stale: true })
  })

  it('never rejects', async () => {
    // Every caller is a screen an examiner is waiting on.
    await expect(allowedScopes({ db, authed: offline() })).resolves.toBeDefined()
  })
})

describe('an answer that cannot be used', () => {
  it('treats an empty list as no answer rather than as no contests', async () => {
    // The portal refuses to save an empty list, so this should not happen.
    // If it ever does, the reading must not be "nobody may run anything".
    const result = await allowedScopes({ db, authed: portal([]) })

    expect(result.scopes).toEqual(['state', 'national'])
    expect(result.stale).toBe(true)
  })

  it('treats a list of nothing it knows the same way', async () => {
    const result = await allowedScopes({ db, authed: portal(['district']) })

    expect(result.scopes).toEqual(['state', 'national'])
  })

  it('treats a value that is not a list the same way', async () => {
    const result = await allowedScopes({ db, authed: portal({ state: true }) })

    expect(result.scopes).toEqual(['state', 'national'])
  })

  it('does not overwrite a good remembered answer with a bad one', async () => {
    // A portal that starts answering nonsense must not wipe what it said
    // when it was working.
    await allowedScopes({ db, authed: portal(['state']) })

    await allowedScopes({ db, authed: portal([]) })
    const afterwards = await allowedScopes({ db, authed: offline() })

    expect(afterwards.scopes).toEqual(['state'])
  })
})
