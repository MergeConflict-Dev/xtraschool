import { Card, Select } from '@extraschool/ui'

import type { Role } from '../auth/roles'
import { Pick } from '../filters/Pick'
import { SearchBox } from '../filters/SearchBox'
import {
  ROLE_CHOICES,
  USER_SORTS,
  type UserFilters,
  type UserSortValue,
  type UserStatus,
} from './userFilters'

interface Props {
  filters: UserFilters
  setFilter: (patch: Partial<UserFilters>) => void
  reset: () => void
  isFiltered: boolean
}

/** PT-002: search, role, status, sort. */
export function UserFilterBar({ filters, setFilter, reset, isFiltered }: Props) {
  return (
    <Card className="es-filters">
      <div className="es-filters__top">
        <SearchBox
          value={filters.q}
          onSearch={(value) => setFilter({ q: value })}
          placeholder="Search name or email"
        />
      </div>

      <div className="es-filters__row">
        <Pick
          label="Role"
          value={filters.role ?? ''}
          choices={ROLE_CHOICES}
          onPick={(value) => setFilter({ role: value === '' ? null : (value as Role) })}
        />

        {/*
          Three options rather than a checkbox. "Disabled accounts are
          included by default" is the API's behaviour, and a tick box can
          only say two of the three things somebody wants to ask.
        */}
        <Pick
          label="Status"
          value={filters.status ?? ''}
          choices={[
            { value: '', label: 'Any status' },
            { value: 'active', label: 'Active' },
            { value: 'disabled', label: 'Disabled' },
          ]}
          onPick={(value) => setFilter({ status: value === '' ? null : (value as UserStatus) })}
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
            onChange={(event) => setFilter({ sort: event.target.value as UserSortValue })}
          >
            {USER_SORTS.map((sort) => (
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
