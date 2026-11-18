import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

import { ROLES, ROLE_LABELS, isRole, type Role } from '../auth/roles'

/** Matching the word and session tables, so every table pages alike. */
export const USER_PAGE_SIZE = 20

/**
 * What the API will order by.
 *
 * `last_login_at` is missing and cannot be added: it is null for an account
 * nobody has used, the API's sort whitelist refuses nullable columns, and a
 * request naming it is a 422. Sorting by "last seen" needs an expression on
 * the server, not a option here.
 */
export const USER_SORTS = [
  { value: 'name', label: 'Name A–Z' },
  { value: '-name', label: 'Name Z–A' },
  { value: 'email', label: 'Email A–Z' },
  { value: '-created_at', label: 'Newest first' },
  { value: 'created_at', label: 'Oldest first' },
] as const

export type UserSortValue = (typeof USER_SORTS)[number]['value']

/** Three states, not a checkbox: "either" is the default and has to be sayable. */
export type UserStatus = 'active' | 'disabled'

export interface UserFilters {
  q: string
  role: Role | null
  status: UserStatus | null
  sort: UserSortValue
  page: number
}

export const USER_DEFAULTS: UserFilters = {
  q: '',
  role: null,
  status: null,
  sort: 'name',
  page: 1,
}

function parseRole(value: string | null): Role | null {
  return isRole(value) ? value : null
}

function parseStatus(value: string | null): UserStatus | null {
  return value === 'active' || value === 'disabled' ? value : null
}

function parseSort(value: string | null): UserSortValue {
  return USER_SORTS.some((sort) => sort.value === value)
    ? (value as UserSortValue)
    : USER_DEFAULTS.sort
}

/** The filter's options. ROLE_LABELS is the one place a role is spelled. */
export const ROLE_CHOICES = [
  { value: '', label: 'Any role' },
  ...ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] })),
]

/**
 * Filters live in the URL, as they do for words and sessions.
 *
 * It earns its keep here too: "who are the organisers" is a question asked
 * on somebody else's behalf, and the answer should be a link they can be
 * sent rather than a list of clicks to repeat.
 */
export function useUserFilters(): {
  filters: UserFilters
  setFilter: (patch: Partial<UserFilters>) => void
  reset: () => void
  isFiltered: boolean
} {
  const [params, setParams] = useSearchParams()

  const filters: UserFilters = {
    q: params.get('q') ?? '',
    role: parseRole(params.get('role')),
    status: parseStatus(params.get('status')),
    sort: parseSort(params.get('sort')),
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<UserFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged: Partial<UserFilters> = { ...patch }

          // Same rule as the other two tables (DESIGN.md 2.4): narrowing
          // from page six lands on an empty page, which reads as "nobody
          // matches" when in fact the matches are on page one.
          if (merged.page === undefined && Object.keys(merged).length > 0) merged.page = 1

          for (const [key, value] of Object.entries(merged)) {
            const empty = value === null || value === '' || (key === 'page' && value === 1)
            if (empty) next.delete(key)
            else next.set(key, String(value))
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const reset = useCallback(() => setParams(new URLSearchParams(), { replace: true }), [setParams])

  const isFiltered = filters.q !== '' || filters.role !== null || filters.status !== null

  return { filters, setFilter, reset, isFiltered }
}
