import { ROLES, ROLE_LABELS, type Role } from '../auth/roles'

/**
 * What each role is for, in one line.
 *
 * Six role names mean nothing to somebody adding their first colleague, and
 * the cost of guessing is handing a stranger more of the platform than they
 * need. The wording follows the permission matrix in
 * security/permissions.py; if that changes, this is wrong and should be
 * changed with it.
 */
const WHAT_IT_MEANS: Record<Role, string> = {
  admin: 'Everything, including adding and removing people.',
  organiser: 'Runs evaluations and keeps the word list.',
  evaluator: 'Scores entries and reviews what the model scored.',
  judge: 'Checks the shortlist at the end.',
  viewer: 'Reads results and reports. Changes nothing.',
  examiner: 'Signs in to the desktop app and runs Spell Bee contests.',
}

/**
 * The roles held, as checkboxes.
 *
 * Checkboxes rather than a multi-select: there are six, the list never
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
  value: readonly Role[]
  onChange: (roles: Role[]) => void
  /** Labels for grants scoped to one evaluation, which this cannot edit. */
  scoped?: readonly string[]
  disabled?: boolean
}) {
  function toggle(role: Role, checked: boolean) {
    onChange(checked ? [...value, role] : value.filter((held) => held !== role))
  }

  return (
    <fieldset className="es-roles">
      {/* Hidden, not removed: the fieldset still needs a name for a
          screen reader, and the visible one is the section heading two
          lines above -- printing both put "Roles" over "ROLES". */}
      <legend className="es-sr-only">Roles</legend>

      {ROLES.map((role) => (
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
          Also holds {scoped.join(', ')}. Roles given for one evaluation are managed on that
          evaluation and are kept as they are when this form is saved.
        </p>
      )}
    </fieldset>
  )
}
