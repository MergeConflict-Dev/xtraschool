import { Card, Select } from '@extraschool/ui'

import { Pick } from '../filters/Pick'
import { SearchBox } from '../filters/SearchBox'
import {
  EVALUATION_SORTS,
  yearChoices,
  type EvaluationFilters,
  type EvaluationSortValue,
} from './evaluationFilters'

interface Props {
  filters: EvaluationFilters
  setFilter: (patch: Partial<EvaluationFilters>) => void
  reset: () => void
  isFiltered: boolean
}

/**
 * DESIGN.md 3.3: search, year, module, status, state, sort.
 *
 * There is no state filter, and it is not an oversight. A contest's states
 * are the states of its students, and students arrive with PT-006 -- the
 * API does not accept the parameter yet precisely so that it cannot
 * silently match everything.
 */
export function EvaluationFilterBar({ filters, setFilter, reset, isFiltered }: Props) {
  return (
    <Card className="es-filters">
      <div className="es-filters__top">
        <SearchBox
          value={filters.q}
          onSearch={(value) => setFilter({ q: value })}
          placeholder="Search name or theme"
        />
      </div>

      <div className="es-filters__row">
        <Pick
          label="Module"
          value={filters.module ?? ''}
          choices={[
            { value: '', label: 'Both modules' },
            { value: 'handwriting', label: 'Handwriting' },
            { value: 'drawing', label: 'Drawing' },
          ]}
          onPick={(value) =>
            setFilter({ module: value === '' ? null : (value as EvaluationFilters['module']) })
          }
        />

        <Pick
          label="Year"
          value={filters.year === null ? '' : String(filters.year)}
          choices={[
            { value: '', label: 'Any year' },
            ...yearChoices().map((year) => ({ value: String(year), label: String(year) })),
          ]}
          onPick={(value) => setFilter({ year: value === '' ? null : Number(value) })}
        />

        <Pick
          label="Status"
          value={filters.status ?? ''}
          choices={[
            { value: '', label: 'Any status' },
            { value: 'open', label: 'Open' },
            { value: 'finalised', label: 'Finalised' },
            { value: 'archived', label: 'Archived' },
          ]}
          onPick={(value) =>
            setFilter({ status: value === '' ? null : (value as EvaluationFilters['status']) })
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
            onChange={(event) => setFilter({ sort: event.target.value as EvaluationSortValue })}
          >
            {EVALUATION_SORTS.map((sort) => (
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
