import { Card, Select } from '@extraschool/ui'

import { Pick } from '../filters/Pick'
import { SearchBox } from '../filters/SearchBox'
import { SORTS, type SortValue, type WordFilters } from './filters'
import { RECORDING, type Speaker } from './useSpeak'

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

/** DESIGN.md 3.11: search, level, class, scope, sort, voice, "Read meaning too".
 *
 * The search matches the word and not the meaning. It did both, which
 * buried the entry being looked for under every definition that happened
 * to mention it; this box is for checking whether a word is in the list.
 * "Read meaning too" below is unrelated -- that is about playback. */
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
  return (
    <Card className="es-filters">
      <div className="es-filters__top">
        <SearchBox
          value={filters.q}
          onSearch={(value) => setFilter({ q: value })}
          placeholder="Search words"
        />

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

          {/* Always rendered, and always offering the recording. It used to
              be replaced by a note wherever speechSynthesis was missing,
              which was right while the synthesiser was the only thing that
              ever spoke -- a recording needs nothing from it. */}
          <Select
            label="Voice"
            labelHidden
            value={speaker.voiceName}
            onChange={(event) => speaker.setVoiceName(event.target.value)}
            fieldClassName="es-voice__select"
          >
            {/* First and default: the voice a child actually hears. Picking
                a named voice below reads the word with the browser instead,
                recording or no recording, which is how the two get
                compared. */}
            <option value={RECORDING}>Recording (Indian)</option>
            {speaker.voices.map((voice) => (
              <option key={voice.name} value={voice.name}>
                {voice.name} ({voice.lang})
              </option>
            ))}
          </Select>

          {!speaker.supported && (
            <p className="es-filters__note">
              This browser cannot read words aloud, so only recorded words will play.
            </p>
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
        <Pick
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
          <Pick
            label="Class"
            value={filters.classNumber === null ? '' : String(filters.classNumber)}
            choices={[
              { value: '', label: 'All' },
              ...classes.map((value) => ({ value: String(value), label: `Class ${value}` })),
            ]}
            onPick={(value) => setFilter({ classNumber: value === '' ? null : Number(value) })}
          />
        )}

        <Pick
          label="Scope"
          value={filters.scope ?? ''}
          choices={[
            { value: '', label: 'Any' },
            { value: 'national', label: 'National' },
            { value: 'state', label: 'State' },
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
