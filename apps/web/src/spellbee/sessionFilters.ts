import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

/** Matching the word list, so the two tables page the same way. */
export const SESSION_PAGE_SIZE = 20

/**
 * What the API will order by.
 *
 * Duration is missing on purpose and cannot be added here: it is
 * `ended_at - started_at`, an expression rather than a column, so the API's
 * sort whitelist refuses it and a request naming it is a 422. Sorting the
 * page already on screen is a job for the table header, not the database.
 */
export const SESSION_SORTS = [
  { value: '-started_at', label: 'Newest first' },
  { value: 'started_at', label: 'Oldest first' },
  { value: '-started_level,-started_at', label: 'Level 2 first' },
] as const

export type SessionSortValue = (typeof SESSION_SORTS)[number]['value']

export type SessionScope = 'national' | 'state' | 'both'

export interface SessionFilters {
  q: string
  examinerId: string | null
  scope: SessionScope | null
  startedLevel: 1 | 2 | null
  /** `yyyy-mm-dd`, as a date input gives it. Converted at the API boundary. */
  from: string
  to: string
  sort: SessionSortValue
  page: number
}

export const SESSION_DEFAULTS: SessionFilters = {
  q: '',
  examinerId: null,
  scope: null,
  startedLevel: null,
  from: '',
  to: '',
  sort: '-started_at',
  page: 1,
}

function parseScope(value: string | null): SessionScope | null {
  return value === 'national' || value === 'state' || value === 'both' ? value : null
}

function parseSort(value: string | null): SessionSortValue {
  return SESSION_SORTS.some((sort) => sort.value === value)
    ? (value as SessionSortValue)
    : SESSION_DEFAULTS.sort
}

/** `yyyy-mm-dd`, and nothing else. A half-typed date must not reach the API. */
const DATE = /^\d{4}-\d{2}-\d{2}$/

function parseDate(value: string | null): string {
  return value && DATE.test(value) ? value : ''
}

/**
 * The instant a day begins, in the reader's own timezone.
 *
 * A date input hands back `2026-11-10` with no zone, and the API compares
 * against timestamps stored in UTC. Treating the string as UTC would shift
 * the boundary by five and a half hours in India: a contest that ran at
 * 09:00 IST is 03:30 UTC, so "from 10 November" would silently drop the
 * morning's sessions. `new Date(y, m, d)` builds it locally, which is what
 * somebody picking a date on a calendar means.
 */
function startOfLocalDay(value: string, dayOffset = 0): string {
  const [year, month, day] = value.split('-')
  return new Date(Number(year), Number(month) - 1, Number(day) + dayOffset).toISOString()
}

/** `?after=`, inclusive of the chosen day. */
export function afterParam(from: string): string | undefined {
  return from ? startOfLocalDay(from) : undefined
}

/**
 * `?before=`, also inclusive of the chosen day.
 *
 * The API's window is half-open, so `before` is the start of the *next*
 * day. Sending the chosen day's own midnight would exclude everything that
 * happened on it -- and a from/to of the same date would return nothing,
 * which reads as "no sessions" rather than as an off-by-one.
 */
export function beforeParam(to: string): string | undefined {
  return to ? startOfLocalDay(to, 1) : undefined
}

/**
 * Filters live in the URL, as they do for the word list.
 *
 * Here it earns its keep twice over: "which sessions did Asha run last
 * week" is a question somebody asks on behalf of a colleague, and the
 * answer is a link they can send.
 */
export function useSessionFilters(): {
  filters: SessionFilters
  setFilter: (patch: Partial<SessionFilters>) => void
  reset: () => void
  isFiltered: boolean
} {
  const [params, setParams] = useSearchParams()

  const level = params.get('started_level')
  const filters: SessionFilters = {
    q: params.get('q') ?? '',
    examinerId: params.get('examiner_id'),
    scope: parseScope(params.get('scope')),
    startedLevel: level === '1' ? 1 : level === '2' ? 2 : null,
    from: parseDate(params.get('from')),
    to: parseDate(params.get('to')),
    sort: parseSort(params.get('sort')),
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<SessionFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged: Partial<SessionFilters> = { ...patch }

          // Same rule as the word list (DESIGN.md 2.4): narrowing from page
          // six lands on an empty page, which reads as "no sessions".
          if (merged.page === undefined && Object.keys(merged).length > 0) merged.page = 1

          for (const [key, value] of Object.entries(merged)) {
            // camelCase in TypeScript, snake_case in the URL and the API.
            // Translated once, here, rather than carried through the tree.
            const param =
              key === 'examinerId' ? 'examiner_id' : key === 'startedLevel' ? 'started_level' : key
            const empty = value === null || value === '' || (key === 'page' && value === 1)
            if (empty) next.delete(param)
            else next.set(param, String(value))
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const reset = useCallback(() => setParams(new URLSearchParams(), { replace: true }), [setParams])

  const isFiltered =
    filters.q !== '' ||
    filters.examinerId !== null ||
    filters.scope !== null ||
    filters.startedLevel !== null ||
    filters.from !== '' ||
    filters.to !== ''

  return { filters, setFilter, reset, isFiltered }
}

/**
 * The export carries the filters, so what downloads is what is on screen.
 *
 * Built by hand rather than through the generated client because this is an
 * href: the request is same-origin, so the cookie goes with it and the
 * browser's own download gets the filename from Content-Disposition, which
 * a blob URL would throw away.
 */
export function sessionsExportHref(filters: SessionFilters, includeWords: boolean): string {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q)
  if (filters.examinerId) params.set('examiner_id', filters.examinerId)
  if (filters.scope) params.set('scope', filters.scope)
  if (filters.startedLevel !== null) params.set('started_level', String(filters.startedLevel))

  const after = afterParam(filters.from)
  const before = beforeParam(filters.to)
  if (after) params.set('after', after)
  if (before) params.set('before', before)
  if (includeWords) params.set('include_words', 'true')

  const query = params.toString()
  return query ? `/api/exam-sessions/export?${query}` : '/api/exam-sessions/export'
}
