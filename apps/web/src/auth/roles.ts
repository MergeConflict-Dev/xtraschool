/**
 * Roles and what each one may reach.
 *
 * DEVELOPMENT.md 3.3: Admin, Organiser, Evaluator, Judge, Viewer, Examiner.
 * Grants are `(user, role, evaluation_id|null)`, so a role is per-evaluation
 * and not a property of the account — which is why `Session.role` is a
 * single value only until `SH-014` lands and there is something real to put
 * there.
 *
 * ### What is actually wired up today
 *
 * `UserOut` from the API has no role field. `SH-014` adds the grants
 * middleware and `PT-001` the users API; until then the server is the only
 * thing enforcing anything, and it enforces "signed in" and nothing more.
 *
 * So `RequireRole` is real — it reads a role, compares it to a list and
 * redirects — but every signed-in user currently resolves to `admin` and
 * therefore passes every check. That is a deliberate, single, findable
 * placeholder rather than route guards scattered through the app that
 * someone has to go and find later. When the API grows the field, change
 * `roleOf` below and the guards start biting.
 *
 * It is stated here rather than discovered: a guard that silently allows
 * everything looks exactly like a guard that works.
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
 * The one place the portal decides what role someone has.
 *
 * SH-014: replace the body with the grant from the API. Nothing else in the
 * portal reads a role from anywhere but here.
 */
export function roleOf(_user: { id: string }): Role {
  return 'admin'
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}
