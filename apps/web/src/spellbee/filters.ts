import type { Scope } from '@extraschool/api-client'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

/** PT-040's acceptance: 20 per page. */
export const PAGE_SIZE = 20

/** DEVELOPMENT.md 5: debounced search, 300 ms. */
export const SEARCH_DEBOUNCE_MS = 300

export const SORTS = [
  { value: 'word', label: 'Word A–Z' },
  { value: '-word', label: 'Word Z–A' },
  { value: '-created_at', label: 'Newest first' },
  { value: 'created_at', label: 'Oldest first' },
  { value: 'level,word', label: 'Level, then word' },
] as const

export type SortValue = (typeof SORTS)[number]['value']

export interface WordFilters {
  q: string
  level: 1 | 2 | null
  classNumber: number | null
  scope: Scope | null
  sort: SortValue
  page: number
}

export const DEFAULTS: WordFilters = {
  q: '',
  level: null,
  classNumber: null,
  scope: null,
  sort: 'word',
  page: 1,
}

/** The classes a word may belong to. Mirrors MIN_CLASS/MAX_CLASS on the API. */
export const CLASSES = Array.from({ length: 12 }, (_, index) => index + 1)

function parseClass(value: string | null): number | null {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 12 ? parsed : null
}

function parseScope(value: string | null): Scope | null {
  // A URL is typed by hand and shared in chat messages. An old link with
  // ?scope=both reads as "no scope filter" rather than an error page, which
  // is what it meant when the list was one pool.
  return value === 'national' || value === 'state' ? value : null
}

function parseSort(value: string | null): SortValue {
  return SORTS.some((sort) => sort.value === value) ? (value as SortValue) : DEFAULTS.sort
}

/**
 * Filters live in the URL.
 *
 * DEVELOPMENT.md 5: shareable and back-button safe. It is not only a nicety
 * here — "the word is missing from the list" is the commonest Spell Bee
 * support question, and the answer is almost always a filter somebody left
 * on. A URL can be pasted into a message; a component's state cannot.
 */
export function useWordFilters(): {
  filters: WordFilters
  setFilter: (patch: Partial<WordFilters>) => void
  reset: () => void
  isFiltered: boolean
} {
  const [params, setParams] = useSearchParams()

  const filters: WordFilters = {
    q: params.get('q') ?? '',
    level: params.get('level') === '1' ? 1 : params.get('level') === '2' ? 2 : null,
    classNumber: parseClass(params.get('class_number')),
    scope: parseScope(params.get('scope')),
    sort: parseSort(params.get('sort')),
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<WordFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged = { ...patch }

          // DESIGN.md 2.4: "filters reset to page 1". Filtering from page 6
          // of an unfiltered list otherwise lands on an empty page, which
          // reads as "no results" when there are plenty.
          if (merged.page === undefined && Object.keys(merged).length > 0) merged.page = 1

          for (const [key, value] of Object.entries(merged)) {
            // The API and the URL both spell it class_number; only the
            // TypeScript field is camelCase, so translate at the boundary
            // rather than carrying two spellings through the component.
            const param = key === 'classNumber' ? 'class_number' : key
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
    filters.level !== null ||
    filters.classNumber !== null ||
    filters.scope !== null

  return { filters, setFilter, reset, isFiltered }
}

/**
 * The search box types faster than the API can answer.
 *
 * The committed value trails the typed one by 300 ms. Returning both is the
 * point: the input stays responsive because it renders `text`, while the
 * query only moves when typing stops.
 */
export function useDebounced(
  initial: string,
  commit: (value: string) => void,
): [string, (value: string) => void] {
  const [text, setText] = useState(initial)
  const [known, setKnown] = useState(initial)

  // The URL is the source of truth, so a Back press or a cleared filter has
  // to pull the box with it -- otherwise the input keeps the old text while
  // the list shows something else.
  //
  // Adjusted during render rather than in an effect. React documents this
  // shape for exactly this case ("adjusting state when a prop changes"): it
  // re-renders before touching the DOM, where an effect paints the stale
  // value first and corrects it afterwards.
  if (initial !== known) {
    setKnown(initial)
    setText(initial)
  }

  useEffect(() => {
    if (text === initial) return
    const timer = window.setTimeout(() => commit(text), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [text, initial, commit])

  return [text, setText]
}
