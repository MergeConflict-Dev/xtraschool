import type { EvaluationStatus, Module } from '@extraschool/api-client'
import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

/** Matching every other table in the portal. */
export const EVALUATION_PAGE_SIZE = 20

/**
 * What the API will order by.
 *
 * "Last activity" is in DESIGN.md 3.3 and is deliberately missing: it means
 * the most recent entry, mark or audit line, and none of those tables exist
 * yet. The API refuses it rather than quietly sorting by something else, so
 * offering it here would be a 422 on a dropdown.
 */
export const EVALUATION_SORTS = [
  { value: '-created_at', label: 'Newest first' },
  { value: 'created_at', label: 'Oldest first' },
  { value: 'name', label: 'Name A–Z' },
  { value: '-name', label: 'Name Z–A' },
  { value: 'year', label: 'Year, oldest' },
] as const

export type EvaluationSortValue = (typeof EVALUATION_SORTS)[number]['value']

export interface EvaluationFilters {
  q: string
  year: number | null
  /** Fixed by the page -- /evaluations/drawing or /evaluations/handwriting --
   *  never by a filter: the two modules are chosen before the list opens. */
  module: Module | null
  status: EvaluationStatus | null
  sort: EvaluationSortValue
  page: number
}

export const EVALUATION_DEFAULTS: EvaluationFilters = {
  q: '',
  year: null,
  module: null,
  status: null,
  sort: '-created_at',
  page: 1,
}

/** The years worth offering. A contest is set up a year ahead at most. */
export function yearChoices(now = new Date()): number[] {
  const current = now.getFullYear()
  return [current + 1, current, current - 1, current - 2, current - 3]
}

export function parseModule(value: string | null): Module | null {
  return value === 'handwriting' || value === 'drawing' ? value : null
}

function parseStatus(value: string | null): EvaluationStatus | null {
  return value === 'open' || value === 'finalised' || value === 'archived' ? value : null
}

function parseSort(value: string | null): EvaluationSortValue {
  return EVALUATION_SORTS.some((sort) => sort.value === value)
    ? (value as EvaluationSortValue)
    : EVALUATION_DEFAULTS.sort
}

function parseYear(value: string | null): number | null {
  const year = Number(value)
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null
}

/**
 * Filters live in the URL, as they do for words, sessions and users.
 *
 * "Which drawing contests ran in 2025" is a question somebody asks on
 * another person's behalf, and the answer should be a link:
 * /evaluations/drawing?year=2025. The module is the path, not a parameter,
 * so it is passed in rather than read from the query string.
 */
export function useEvaluationFilters(module: Module): {
  filters: EvaluationFilters
  setFilter: (patch: Partial<EvaluationFilters>) => void
  reset: () => void
  isFiltered: boolean
} {
  const [params, setParams] = useSearchParams()

  const filters: EvaluationFilters = {
    q: params.get('q') ?? '',
    year: parseYear(params.get('year')),
    module,
    status: parseStatus(params.get('status')),
    sort: parseSort(params.get('sort')),
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<EvaluationFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged: Partial<EvaluationFilters> = { ...patch }

          // Narrowing from page six lands on an empty page, which reads as
          // "nothing matches" when the matches are on page one.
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

  // Not the module: being on the drawing list is where you are, not a filter
  // to clear.
  const isFiltered = filters.q !== '' || filters.year !== null || filters.status !== null

  return { filters, setFilter, reset, isFiltered }
}
