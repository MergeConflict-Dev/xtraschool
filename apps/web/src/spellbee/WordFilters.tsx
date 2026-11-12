import { Button, Card, Input, Select } from '@extraschool/ui'

import { CLASSES, SORTS, useDebounced, type SortValue, type WordFilters } from './filters'
import type { Speaker } from './useSpeak'

interface Props {
  filters: WordFilters
  setFilter: (patch: Partial<WordFilters>) => void
  reset: () => void
  isFiltered: boolean
  speaker: Speaker
  withMeaning: boolean
  setWithMeaning: (value: boolean) => void
}

/** DESIGN.md 3.11: search, level, class, scope, sort, voice, "Also read the meaning". */
export function WordFilterBar({
  filters,
  setFilter,
  reset,
  isFiltered,
  speaker,
  withMeaning,
  setWithMeaning,
}: Props) {
  const [text, setText] = useDebounced(filters.q, (value) => setFilter({ q: value }))

  return (
    <Card className="es-filters">
      <div className="es-filters__row">
        <Input
          label="Search"
          type="search"
          placeholder="Word or meaning"
          value={text}
          onChange={(event) => setText(event.target.value)}
          fieldClassName="es-filters__search"
        />

        <Select
          label="Level"
          value={filters.level === null ? '' : String(filters.level)}
          onChange={(event) =>
            setFilter({
              level: event.target.value === '' ? null : (Number(event.target.value) as 1 | 2),
            })
          }
        >
          <option value="">Any level</option>
          <option value="1">Level 1</option>
          <option value="2">Level 2</option>
        </Select>

        <Select
          label="Class"
          value={filters.classNumber === null ? '' : String(filters.classNumber)}
          onChange={(event) =>
            setFilter({
              classNumber: event.target.value === '' ? null : Number(event.target.value),
            })
          }
        >
          <option value="">Any class</option>
          {CLASSES.map((value) => (
            <option key={value} value={value}>
              Class {value}
            </option>
          ))}
        </Select>

        <Select
          label="Scope"
          hint="National includes words marked both."
          value={filters.scope ?? ''}
          onChange={(event) =>
            setFilter({
              scope:
                event.target.value === '' ? null : (event.target.value as WordFilters['scope']),
            })
          }
        >
          <option value="">Any scope</option>
          <option value="national">National</option>
          <option value="state">State</option>
          <option value="both">Both</option>
        </Select>

        <Select
          label="Sort"
          value={filters.sort}
          onChange={(event) => setFilter({ sort: event.target.value as SortValue })}
        >
          {SORTS.map((sort) => (
            <option key={sort.value} value={sort.value}>
              {sort.label}
            </option>
          ))}
        </Select>

        {isFiltered && (
          <Button variant="ghost" onClick={reset} className="es-filters__clear">
            Clear filters
          </Button>
        )}
      </div>

      <div className="es-filters__row es-filters__row--audio">
        {speaker.supported ? (
          <Select
            label="Voice"
            hint="Used when a word has no recording yet."
            value={speaker.voiceName ?? ''}
            onChange={(event) => speaker.setVoiceName(event.target.value)}
            disabled={speaker.voices.length === 0}
            fieldClassName="es-filters__voice"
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
          <span>Also read the meaning</span>
        </label>
      </div>
    </Card>
  )
}
