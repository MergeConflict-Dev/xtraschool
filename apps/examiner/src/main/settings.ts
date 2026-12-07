import type { RequestOptions } from './api/client'
import type { Scope } from '../shared/exam'
import { SCOPES } from '../shared/exam'
import type { AllowedScopes } from '../shared/settings'
import { ALL_SCOPES } from '../shared/settings'
import type { Database } from './db'
import { AppStateKey, readText, writeText } from './db/app-state'

/**
 * Which contests this portal allows, asked fresh (PT-0xx).
 *
 * The portal decides whether examiners may run the state contest, the
 * national one, or both, and the setup screen must offer only what is
 * allowed. **Asked over the network every time it is needed**, not read off
 * the 60-second sync poll: a Spell Bee session is run on a video call, so
 * the connection is a precondition of the exam rather than something to
 * hope for, and an examiner who is told the wrong thing here sits a child
 * for a contest that is not running.
 *
 * The cache is not for working offline. It is for the two seconds when a
 * Cloud Run instance is cold or a hotel wifi drops a packet: without it,
 * a blip between two children would stop the evening with a room waiting.
 * So a failed fetch falls back to the last answer the portal gave, and says
 * it is doing so -- the screen shows that the setting could not be
 * refreshed, rather than quietly pretending it was.
 */

/** What `authed` needs to be, so tests do not need the whole AuthService. */
export interface SettingsDeps {
  db: Database
  /**
   * `AuthService.authed`, bound -- not a lambda around it. A wrapper that
   * takes only the path satisfies this type and quietly throws the options
   * away; see the note at the ipc handler for what that cost.
   */
  authed: <T>(path: string, options?: RequestOptions) => Promise<T>
}

/**
 * Under /examiner, with the rest of what this app calls.
 *
 * Not the portal's `/settings/spellbee`: that one is gated on the session
 * cookie a browser holds, and this process authenticates with a bearer
 * token, so it answered 401 and the setup screen said the portal could not
 * be reached. Both serve the same row -- see routers/settings.py.
 */
export const SETTINGS_ENDPOINT = '/examiner/settings'

/** The portal's shape. snake_case-free: this one is already plain. */
interface SpellBeeSettingsOut {
  scopes: string[]
}

/**
 * The stored value as scopes, or null if it cannot be used.
 *
 * Order is fixed here rather than taken from the portal, so the chips are
 * always in the same order whatever came back.
 */
function clean(raw: unknown): Scope[] | null {
  if (!Array.isArray(raw)) return null
  const allowed = new Set(raw.filter((value): value is string => typeof value === 'string'))
  const scopes = SCOPES.filter((scope) => allowed.has(scope))
  return scopes.length > 0 ? scopes : null
}

/**
 * Ask the portal. Falls back to the last answer, then to both.
 *
 * Never throws and never returns an empty list. A laptop that has never
 * reached the portal gets both, which is what the app did before this
 * setting existed -- being unable to read a setting must not be the same as
 * being told no contest may run.
 */
export async function allowedScopes(deps: SettingsDeps): Promise<AllowedScopes> {
  try {
    // `method` spelled out: AuthService.authed posts by default, and a
    // POST here is a 404 that would look exactly like the portal being
    // unreachable -- the app would quietly fall back to both, for ever.
    const body = await deps.authed<SpellBeeSettingsOut>(SETTINGS_ENDPOINT, { method: 'GET' })
    const scopes = clean(body?.scopes)
    if (scopes) {
      writeText(deps.db, AppStateKey.allowedScopes, scopes.join(','), new Date().toISOString())
      return { scopes, stale: false }
    }
    // Reached the portal and it said something unusable. Treated as a
    // failure rather than as "none allowed", for the same reason as above.
  } catch {
    // Deliberately swallowed. Every caller is a screen an examiner is
    // waiting on, and the useful thing to do with a failure here is carry
    // on with the last known answer and say so.
  }

  const remembered = clean(readText(deps.db, AppStateKey.allowedScopes)?.split(','))
  return { scopes: remembered ?? [...ALL_SCOPES], stale: true }
}
