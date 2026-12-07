import type { Scope } from '@extraschool/api-client'
import { Button, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'

import { errorMessage } from '../api/client'
import {
  SCOPES,
  SCOPE_HINTS,
  SCOPE_LABELS,
  useSaveSpellBeeScopes,
  useSpellBeeScopes,
} from './useSpellBeeSettings'

/**
 * Which contests examiners may run, as two checkboxes.
 *
 * **At least one has to stay on.** None is not a configuration -- it is
 * every examiner in the country opening the app to a setup screen with no
 * button on it, and nothing on that screen to explain why. So the last
 * ticked box is disabled rather than left to fail on Save: the person is
 * told where the floor is before they walk into it. The API enforces the
 * same rule, because a rule that lives only in a browser is one request
 * away from being broken.
 *
 * The change reaches the desktop app at the next setup screen or next
 * student, not at the next sync -- it is asked for over the network each
 * time, so an examiner mid-session is never interrupted and the one after
 * them gets the new rule.
 */
export function ConfigureScopes({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = useSpellBeeScopes({ enabled: open })
  const save = useSaveSpellBeeScopes()

  const saved = settings.data?.data.scopes
  // Null until something is touched, so the boxes follow the answer as it
  // arrives rather than being frozen to whatever was known when the panel
  // opened. Cleared on close, which is what resets the form.
  const [draft, setDraft] = useState<Scope[] | null>(null)
  const chosen = draft ?? saved ?? []

  const dirty =
    draft !== null && saved !== undefined && [...draft].sort().join() !== [...saved].sort().join()

  function close() {
    setDraft(null)
    save.reset()
    onClose()
  }

  function toggle(scope: Scope, on: boolean) {
    setDraft(
      on
        ? [...SCOPES].filter((s) => s === scope || chosen.includes(s))
        : chosen.filter((s) => s !== scope),
    )
  }

  async function onSave() {
    try {
      await save.mutateAsync(chosen)
      toast.success(
        chosen.length === SCOPES.length
          ? 'Examiners may run both contests.'
          : `Examiners may run the ${SCOPE_LABELS[chosen[0] as Scope].toLowerCase()} contest only.`,
      )
      close()
    } catch (error) {
      toast.error(errorMessage(error, 'Could not save that. Try again.'))
    }
  }

  return (
    <SlideOver
      open={open}
      onClose={close}
      title="Configure Spell Bee"
      description="Which contests examiners may run."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={save.isPending}
            disabled={!dirty}
            onClick={() => void onSave()}
          >
            Save
          </Button>
        </>
      }
    >
      {settings.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(settings.error, 'The setting could not be loaded.')}{' '}
          <button type="button" className="es-linkBtn" onClick={() => void settings.refetch()}>
            Try again
          </button>
        </p>
      ) : settings.isPending ? (
        <p className="es-muted">Loading…</p>
      ) : (
        <fieldset className="es-roles">
          <legend className="es-sr-only">Contests examiners may run</legend>

          {SCOPES.map((scope) => {
            const on = chosen.includes(scope)
            // The floor, enforced in the control rather than on Save.
            const last = on && chosen.length === 1
            return (
              <label key={scope} className="es-roles__row">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={last || save.isPending}
                  onChange={(event) => toggle(scope, event.target.checked)}
                />
                <span>
                  <span className="es-roles__name">{SCOPE_LABELS[scope]}</span>
                  <span className="es-roles__hint">{SCOPE_HINTS[scope]}</span>
                </span>
              </label>
            )
          })}

          <p className="es-roles__scoped">
            {chosen.length === 1
              ? `Only ${SCOPE_LABELS[chosen[0] as Scope]} is running, so it cannot be turned off. Turn the other on first.`
              : 'One of the two has to stay on. Examiners see only what is ticked here, from their next session onwards.'}
          </p>
        </fieldset>
      )}
    </SlideOver>
  )
}
