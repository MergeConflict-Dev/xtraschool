import { Card, Select } from '@extraschool/ui'

import { Pick, PickDate } from '../filters/Pick'
import { SearchBox } from '../filters/SearchBox'
import { SESSION_SORTS, type SessionFilters, type SessionSortValue } from './sessionFilters'

interface Props {
  filters: SessionFilters
  setFilter: (patch: Partial<SessionFilters>) => void
  reset: () => void
  isFiltered: boolean
}

/**
 * Search, level, scope, a date range and a sort.
 *
 * The search box looks for the examiner rather than the words asked. A
 * session has no text of its own, and matching on its transcript would
 * return rows for a reason none of their columns shows -- which reads as a
 * bug in the filter rather than as a feature.
 */
export function SessionFilterBar({ filters, setFilter, reset, isFiltered }: Props) {
  return (
    <Card className="es-filters">
      <div className="es-filters__top">
        <SearchBox
          value={filters.q}
          onSearch={(value) => setFilter({ q: value })}
          placeholder="Search examiner name or email"
        />
      </div>

      <div className="es-filters__row">
        <Pick
          label="Level"
          value={filters.startedLevel === null ? '' : String(filters.startedLevel)}
          choices={[
            { value: '', label: 'All' },
            { value: '1', label: 'Started at 1' },
            { value: '2', label: 'Started at 2' },
          ]}
          onPick={(value) =>
            setFilter({ startedLevel: value === '' ? null : (Number(value) as 1 | 2) })
          }
        />

        <Pick
          label="Scope"
          value={filters.scope ?? ''}
          choices={[
            { value: '', label: 'Any' },
            { value: 'national', label: 'National' },
            { value: 'state', label: 'State' },
            { value: 'both', label: 'Both' },
          ]}
          onPick={(value) =>
            setFilter({ scope: value === '' ? null : (value as SessionFilters['scope']) })
          }
        />

        {/* `max`/`min` bound each field by the other, so the two cannot be
            put the wrong way round. A range that excludes everything
            returns an empty table with nothing on screen explaining why. */}
        <PickDate
          label="From"
          value={filters.from}
          max={filters.to || undefined}
          onPick={(value) => setFilter({ from: value })}
        />
        <PickDate
          label="To"
          value={filters.to}
          min={filters.from || undefined}
          onPick={(value) => setFilter({ to: value })}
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
            onChange={(event) => setFilter({ sort: event.target.value as SessionSortValue })}
          >
            {SESSION_SORTS.map((sort) => (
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
