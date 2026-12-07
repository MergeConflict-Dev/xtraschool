import type { Scope } from './exam'

/**
 * What the portal has decided this installation may run.
 *
 * The portal's Configure panel turns the state contest and the national one
 * on and off, and the setup screen offers only what is left. Asked over the
 * network each time it is needed -- see main/settings.ts for why that, and
 * not the sync poll.
 *
 * Imports nothing but a type, like the rest of src/shared.
 */

/**
 * Both, in the order they are always shown.
 *
 * Also the answer when nothing is known. A laptop that has never reached
 * the portal, or that cannot reach it now and has nothing remembered, gets
 * both -- which is what the app did before this setting existed. Defaulting
 * to fewer would turn an unreadable setting into a contest nobody can run.
 */
export const ALL_SCOPES = ['state', 'national'] as const satisfies readonly Scope[]

export interface AllowedScopes {
  /** Never empty. In ALL_SCOPES order, whatever order the portal sent. */
  scopes: Scope[]
  /**
   * True when the portal could not be reached and this is the last answer
   * it gave (or the default). The screen says so rather than presenting a
   * guess as the current rule.
   */
  stale: boolean
}
