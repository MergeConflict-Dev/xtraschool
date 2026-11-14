import { Card, Select } from '@extraschool/ui'

import { SORTS, useDebounced, type SortValue, type WordFilters } from './filters'
import type { Speaker } from './useSpeak'

interface Props {
  filters: WordFilters
  setFilter: (patch: Partial<WordFilters>) => void
  reset: () => void
  isFiltered: boolean
  speaker: Speaker
  withMeaning: boolean
  setWithMeaning: (value: boolean) => void
  /** Classes that actually hold words, ascending. Empty until counted. */
  classes: readonly number[]
}

interface Choice {
  value: string
  label: string
}

/**
 * One row of choices, as buttons rather than a dropdown.
 *
 * Levels and scopes are two or three options each and they are switched
 * constantly while checking a list. A select hides them behind a click and
 * costs two more to change; laid out, the current one is readable without
 * opening anything and any other is one press away.
 *
 * `radiogroup` rather than a row of buttons: exactly one is in force, which
 * is what a radio group means, and it gets arrow-key navigation for free.
 */
function Choices({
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
  return (
    <div className="es-choices">
      <span className="es-choices__label" id={`choices-${label}`}>
        {label}
      </span>
      <div className="es-choices__set" role="radiogroup" aria-labelledby={`choices-${label}`}>
        {choices.map((choice) => (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={choice.value === value}
            className="es-choice"
            onClick={() => onPick(choice.value)}
          >
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** DESIGN.md 3.11: search, level, class, scope, sort, voice, "Read meaning too". */
export function WordFilterBar({
  filters,
  setFilter,
  reset,
  isFiltered,
  speaker,
  withMeaning,
  setWithMeaning,
  classes,
}: Props) {
  const [text, setText] = useDebounced(filters.q, (value) => setFilter({ q: value }))

  return (
    <Card className="es-filters">
      <div className="es-filters__top">
        <div className="es-search">
          <span className="es-search__icon" aria-hidden="true">
            {/* Inline rather than an icon font: two paths, and the CSP
                allows no stylesheet host that would carry one. */}
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor">
              <circle cx="7" cy="7" r="4.5" strokeWidth="1.6" />
              <path d="M10.5 10.5 14 14" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <input
            type="search"
            aria-label="Search"
            placeholder="Search word or meaning"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>

        {/* The voice belongs to playback, not to the filters, so it is
            tinted and set apart rather than sitting in the same row as
            them. It was a strip across the bottom of this card, which put
            the thing you touch least at the end of the longest journey. */}
        <div className="es-voice">
          <span className="es-voice__icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
              <path d="M7 2.5 4 5H2v6h2l3 2.5z" />
              <path
                d="M10 5.5a3.5 3.5 0 0 1 0 5M12 3.5a6.5 6.5 0 0 1 0 9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </span>

          {speaker.supported ? (
            <Select
              label="Voice"
              labelHidden
              value={speaker.voiceName ?? ''}
              onChange={(event) => speaker.setVoiceName(event.target.value)}
              disabled={speaker.voices.length === 0}
              fieldClassName="es-voice__select"
            >
              {speaker.voices.length === 0 ? (
                <option value="">No voices installed</option>
              ) : (
                speaker.voices.map((voice) => (
                  <option key={voice.name} value={voice.name}>
                    {voice.name} ({voice.lang})
                  </option>
                ))
              )}
            </Select>
          ) : (
            <p className="es-filters__note">This browser cannot read words aloud.</p>
          )}

          <label className="es-check">
            <input
              type="checkbox"
              checked={withMeaning}
              onChange={(event) => setWithMeaning(event.target.checked)}
            />
            <span>Read meaning too</span>
          </label>
        </div>
      </div>

      <div className="es-filters__row">
        <Choices
          label="Level"
          value={filters.level === null ? '' : String(filters.level)}
          choices={[
            { value: '', label: 'All' },
            { value: '1', label: 'Level 1' },
            { value: '2', label: 'Level 2' },
          ]}
          onPick={(value) => setFilter({ level: value === '' ? null : (Number(value) as 1 | 2) })}
        />

        {/* Only the classes that hold words. Twelve buttons, ten of which
            find nothing, is a worse answer than two. Hidden entirely until
            the count arrives, rather than flashing a lone "All". */}
        {classes.length > 0 && (
          <Choices
            label="Class"
            value={filters.classNumber === null ? '' : String(filters.classNumber)}
            choices={[
              { value: '', label: 'All' },
              ...classes.map((value) => ({ value: String(value), label: `Class ${value}` })),
            ]}
            onPick={(value) => setFilter({ classNumber: value === '' ? null : Number(value) })}
          />
        )}

        <Choices
          label="Scope"
          value={filters.scope ?? ''}
          choices={[
            { value: '', label: 'Any' },
            { value: 'national', label: 'National' },
            { value: 'state', label: 'State' },
            { value: 'both', label: 'Both' },
          ]}
          onPick={(value) =>
            setFilter({ scope: value === '' ? null : (value as WordFilters['scope']) })
          }
        />

        <div className="es-filters__end">
          {isFiltered && (
            <button type="button" className="es-linkBtn" onClick={reset}>
              Clear filters
            </button>
          )}
          <Select
            label="Sort"
            labelHidden
            value={filters.sort}
            onChange={(event) => setFilter({ sort: event.target.value as SortValue })}
          >
            {SORTS.map((sort) => (
              <option key={sort.value} value={sort.value}>
                {sort.label}
              </option>
            ))}
          </Select>
        </div>
      </div>
    </Card>
  )
}
