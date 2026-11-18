import { useId } from 'react'

export interface Choice {
  value: string
  label: string
}

/**
 * One filter, as a dropdown styled to match the bar it sits in.
 *
 * Buttons were tried first and worked while Class held two options. With
 * the handbooks for Classes 1 to 12 loaded it became a row of thirteen,
 * which wraps onto its own line and pushes the table off the screen. A
 * dropdown costs one click and takes the space of one choice rather than
 * all of them.
 *
 * A real `select`, not a hand-rolled listbox: it brings keyboard support,
 * type-ahead and the platform's own wheel picker on a phone, and a
 * replacement has to re-earn all of that.
 *
 * Extracted from WordFilters when the sessions report (PT-043) needed the
 * same control, and moved out of spellbee/ when the users screen (PT-002)
 * became the third. Nothing about it was ever specific to words.
 */
export function Pick({
  label,
  value,
  choices,
  onPick,
}: {
  label: string
  value: string
  choices: readonly Choice[]
  onPick: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="es-pick">
      <label className="es-pick__label" htmlFor={id}>
        {label}
      </label>
      {/* Filled while a filter is in force, plain while it is not, so the
          bar still answers "what am I looking at?" without being read. */}
      <div className="es-pick__field" data-active={value !== '' || undefined}>
        <select
          id={id}
          className="es-pick__select"
          value={value}
          onChange={(event) => onPick(event.target.value)}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

/**
 * A date bound, in the same shell as `Pick`.
 *
 * `type="date"` rather than a calendar component: it brings the platform's
 * own picker, its own keyboard handling and its own locale, and on a phone
 * it is the control people already know. The value it hands back is
 * `yyyy-mm-dd`, which sessionFilters converts to an instant at the API
 * boundary -- see the note there about why that conversion is local time.
 */
export function PickDate({
  label,
  value,
  min,
  max,
  onPick,
}: {
  label: string
  value: string
  /* `| undefined` spelled out: under exactOptionalPropertyTypes an optional
     key and a key explicitly set to undefined are different types, and the
     caller bounds each field by the other, which is undefined until the
     other date is picked. */
  min?: string | undefined
  max?: string | undefined
  onPick: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="es-pick">
      <label className="es-pick__label" htmlFor={id}>
        {label}
      </label>
      <div className="es-pick__field" data-active={value !== '' || undefined}>
        <input
          id={id}
          type="date"
          className="es-pick__select es-pick__date"
          value={value}
          min={min}
          max={max}
          onChange={(event) => onPick(event.target.value)}
        />
      </div>
    </div>
  )
}
