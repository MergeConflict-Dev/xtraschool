import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

import { api } from '../api/client'
import { OVERVIEW_KEY } from './OverviewPanels'
import { ENTRIES_KEY } from './useBatches'
import { FOLDERS_KEY, LABELS_KEY } from './useEvaluations'

/**
 * Every reconcile and students query starts here, so a master upload or an
 * entry write can refresh them all with one invalidation.
 */
export const RECONCILE_KEY = ['evaluation-reconcile'] as const

export const STUDENT_PAGE_SIZE = 50

export const STATUSES = ['received', 'missing', 'duplicate'] as const
export type StudentStatus = (typeof STATUSES)[number]

export const STATUS_LABEL: Record<StudentStatus, string> = {
  received: 'Received',
  missing: 'Missing',
  duplicate: 'Duplicates',
}

/** What the column headers sort by. */
export const STUDENT_SORTS = ['name', 'reg_no', 'class', 'school', 'coordinator', 'sheet'] as const
export type StudentSort = (typeof STUDENT_SORTS)[number]
export type SortDir = 'asc' | 'desc'

export interface StudentFilters {
  q: string
  state: string | null
  school: string | null
  /** '' is "no coordinator"; null is "any". */
  coordinator: string | null
  status: StudentStatus | null
  /** A class number: 10 is Class X, -2 is LKG. In the URL as `class`. */
  klass: number | null
  sort: StudentSort
  dir: SortDir
  page: number
}

/** Filter names that are not their URL parameter's name. */
const PARAM: Partial<Record<keyof StudentFilters, string>> = { klass: 'class' }

function readClass(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null
  const n = Number(raw)
  return Number.isInteger(n) && n >= -3 && n <= 12 ? n : null
}

/** In the URL, so "Aruna's missing students" is a link that can be sent. */
export function useStudentFilters() {
  const [params, setParams] = useSearchParams()
  const status = params.get('status')
  const sort = params.get('sort')
  const filters: StudentFilters = {
    q: params.get('q') ?? '',
    state: params.get('state'),
    school: params.get('school'),
    coordinator: params.get('coordinator'),
    status: (STATUSES as readonly string[]).includes(status ?? '')
      ? (status as StudentStatus)
      : null,
    klass: readClass(params.get('class')),
    sort: (STUDENT_SORTS as readonly string[]).includes(sort ?? '')
      ? (sort as StudentSort)
      : 'name',
    dir: params.get('dir') === 'desc' ? 'desc' : 'asc',
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<StudentFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged: Partial<StudentFilters> = { ...patch }
          if (merged.page === undefined) merged.page = 1
          // A school belongs to a state: changing the state clears it.
          if ('state' in patch && !('school' in patch)) merged.school = null
          for (const [key, value] of Object.entries(merged)) {
            const empty =
              value === null ||
              (value === '' && key !== 'coordinator') ||
              (key === 'page' && value === 1) ||
              (key === 'sort' && value === 'name') ||
              (key === 'dir' && value === 'asc')
            const name = PARAM[key as keyof StudentFilters] ?? key
            if (empty) next.delete(name)
            else next.set(name, String(value))
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const reset = useCallback(() => setParams(new URLSearchParams(), { replace: true }), [setParams])

  return { filters, setFilter, reset }
}

function filterParams(filters: StudentFilters) {
  return {
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.state ? { state: filters.state } : {}),
    ...(filters.school ? { school: filters.school } : {}),
    ...(filters.coordinator !== null ? { coordinator: filters.coordinator } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.klass !== null ? { _class: filters.klass } : {}),
  }
}

export function useReconcile(evaluationId: string) {
  return useQuery({
    queryKey: [...RECONCILE_KEY, evaluationId, 'summary'] as const,
    queryFn: () => api.evaluation.reconcileSummary({ evaluationId }),
  })
}

export function useStudents(evaluationId: string, filters: StudentFilters) {
  return useQuery({
    queryKey: [...RECONCILE_KEY, evaluationId, 'students', filters] as const,
    queryFn: () =>
      api.evaluation.listStudents({
        evaluationId,
        page: filters.page,
        pageSize: STUDENT_PAGE_SIZE,
        sort: filters.sort,
        dir: filters.dir,
        ...filterParams(filters),
      }),
    placeholderData: (previous) => previous,
  })
}

/**
 * Take students out of the master: all of the ids, or none. Organiser and
 * Admin only (students:remove); a 409 says how many already have sheets.
 *
 * Every count of students moves with it: the list and the reconcile totals
 * (both under RECONCILE_KEY), the Overview, the folder tree's counts, the
 * label selections and the student search on Entries.
 */
export function useRemoveStudents(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) =>
      api.evaluation.removeStudents({ evaluationId, requestBody: { ids } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [...RECONCILE_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: [...OVERVIEW_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: [...FOLDERS_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: LABELS_KEY })
      await queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
    },
  })
}

/** Same-origin, so the download carries the session cookie. */
export function studentsCsvUrl(evaluationId: string, filters: Partial<StudentFilters>): string {
  const { _class, ...rest } = filterParams({
    q: '',
    state: null,
    school: null,
    coordinator: null,
    status: null,
    klass: null,
    sort: 'name',
    dir: 'asc',
    page: 1,
    ...filters,
  })
  const params = new URLSearchParams(rest)
  if (_class !== undefined) params.set('class', String(_class))
  const query = params.toString()
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/students.csv${query ? `?${query}` : ''}`
}
