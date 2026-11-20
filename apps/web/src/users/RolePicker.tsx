import { PORTAL_ROLES, ROLE_LABELS, type PortalRole } from '../auth/roles'

/**
 * What each role is for, in one line.
 *
 * Role names mean nothing to somebody adding their first colleague, and
 * the cost of guessing is handing a stranger more of the platform than they
 * need. The wording follows the permission matrix in
 * security/permissions.py; if that changes, this is wrong and should be
 * changed with it.
 */
const WHAT_IT_MEANS: Record<PortalRole, string> = {
  admin: 'Everything, including adding and removing people.',
  organiser: 'Runs contests and keeps the Spell Bee word list.',
  evaluator: 'Uploads students and scans, scores entries, checks the marks.',
  viewer: 'Reads results and reports. Changes nothing.',
}

/**
 * The roles held, as checkboxes.
 *
 * Checkboxes rather than a multi-select: there are four, the list never
 * grows at runtime, and every one needs a line of explanation beside it,
 * which a `<select multiple>` has nowhere to put.
 *
 * Only global grants. A grant can be scoped to one evaluation -- that is
 * what `evaluation_id` on the API is -- but evaluations do not exist until
 * PT-003, so there is nothing to scope to and an empty picker would be
 * worse than none. Scoped grants a user already holds are shown here as
 * read-only, so that saving this form cannot silently drop one.
 */
export function RolePicker({
  value,
  onChange,
  scoped = [],
  disabled = false,
}: {
  value: readonly PortalRole[]
  onChange: (roles: PortalRole[]) => void
  /** Labels for grants this cannot edit: one contest's, or the desktop app's. */
  scoped?: readonly string[]
  disabled?: boolean
}) {
  function toggle(role: PortalRole, checked: boolean) {
    onChange(checked ? [...value, role] : value.filter((held) => held !== role))
  }

  return (
    <fieldset className="es-roles">
      {/* Hidden, not removed: the fieldset still needs a name for a
          screen reader, and the visible one is the section heading two
          lines above -- printing both put "Roles" over "ROLES". */}
      <legend className="es-sr-only">Roles</legend>

      {PORTAL_ROLES.map((role) => (
        <label key={role} className="es-roles__row">
          <input
            type="checkbox"
            checked={value.includes(role)}
            disabled={disabled}
            onChange={(event) => toggle(role, event.target.checked)}
          />
          <span>
            <span className="es-roles__name">{ROLE_LABELS[role]}</span>
            <span className="es-roles__hint">{WHAT_IT_MEANS[role]}</span>
          </span>
        </label>
      ))}

      {scoped.length > 0 && (
        <p className="es-roles__scoped">
          Also holds {scoped.join(', ')}. These are kept as they are when this form is saved.
        </p>
      )}
    </fieldset>
  )
}
