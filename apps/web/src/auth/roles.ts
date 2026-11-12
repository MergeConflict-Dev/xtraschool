/**
 * Roles and what each one may reach.
 *
 * DEVELOPMENT.md 3.3: Admin, Organiser, Evaluator, Judge, Viewer, Examiner.
 * Grants are `(user, role, evaluation_id|null)`, so a role is per-evaluation
 * and not a property of the account — which is why `Session.role` is a
 * single value only until `SH-014` lands and there is something real to put
 * there.
 *
 * ### What is wired up
 *
 * `SH-014` added `role_grants` and the privilege matrix, and `/auth/me` now
 * returns the roles a user holds **globally** — not on any one evaluation,
 * because evaluations do not exist until `PT-003`. `roleOf` reads that.
 *
 * The portal's guards are a courtesy, not the enforcement. Every endpoint
 * re-checks on every request, so a role resolved wrongly here hides a page
 * rather than exposing one. That is the right way round: the server is the
 * authority, and a privilege baked into a sign-in response would outlive
 * the grant being revoked.
 *
 * A user with several roles resolves to the most capable, because that is
 * what the API will allow them to do. A user with none resolves to
 * `viewer`, which can see least — a brand new account with no grant yet
 * should find the portal empty, not open.
 */

export const ROLES = ['admin', 'organiser', 'evaluator', 'judge', 'viewer', 'examiner'] as const

export type Role = (typeof ROLES)[number]

/** How a role is written when it is shown to a person. */
export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  organiser: 'Organiser',
  evaluator: 'Evaluator',
  judge: 'Judge',
  viewer: 'Viewer',
  examiner: 'Examiner',
}

/**
 * Most capable first. A user holding two grants can do what the more
 * capable one allows, so that is the one the portal should render for.
 */
const BY_CAPABILITY: readonly Role[] = [
  'admin',
  'organiser',
  'evaluator',
  'judge',
  'examiner',
  'viewer',
]

/**
 * The one place the portal decides what role someone has.
 *
 * Nothing else reads a role from anywhere but here.
 */
export function roleOf(user: { roles?: readonly string[] }): Role {
  const held = (user.roles ?? []).filter(isRole)
  return BY_CAPABILITY.find((role) => held.includes(role)) ?? 'viewer'
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}
