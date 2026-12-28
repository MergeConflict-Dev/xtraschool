import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

import { api } from '../api/client'
import { BATCHES_KEY, ENTRIES_KEY } from './useBatches'
import { RECONCILE_KEY } from './useReconcile'

export { ENTRIES_KEY }

export const ENTRY_PAGE_SIZE = 24

/**
 * The images are presigned URLs that last 15 minutes (the API's
 * SIGNED_URL_DOWNLOAD_TTL_SECONDS). Refetching every 10 keeps a page that
 * somebody sits on showing pictures rather than broken images.
 */
const RESIGN_MS = 10 * 60 * 1000

export const KINDS = ['matched', 'duplicate', 'unknown', 'no_code'] as const
export type Kind = (typeof KINDS)[number]

export const KIND_LABEL: Record<Kind, string> = {
  matched: 'Matched',
  duplicate: 'Duplicates',
  /** A file whose name is no register number in the master (or, in a
   *  bundle uploaded before December 2026, a label naming nobody). */
  unknown: 'Unmatched',
  no_code: 'No label',
}

export const ENTRY_SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'school', label: 'School' },
] as const
export type EntrySort = (typeof ENTRY_SORTS)[number]['value']

export interface EntryFilters {
  kind: Kind | null
  q: string
  /** A coordinator's name; '' is the students with none; null is everyone. */
  coordinator: string | null
  sort: EntrySort
  page: number
}

/**
 * The page's state lives in the URL, as every list here does: "the
 * duplicates at Achyuta" is a link somebody can be sent.
 */
export function useEntryFilters() {
  const [params, setParams] = useSearchParams()
  const kind = params.get('kind')
  const sort = params.get('sort')
  const filters: EntryFilters = {
    kind: (KINDS as readonly string[]).includes(kind ?? '') ? (kind as Kind) : null,
    q: params.get('q') ?? '',
    coordinator: params.get('coordinator'),
    sort: ENTRY_SORTS.some((s) => s.value === sort) ? (sort as EntrySort) : 'newest',
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
  }

  const setFilter = useCallback(
    (patch: Partial<EntryFilters>) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous)
          const merged: Partial<EntryFilters> = { ...patch }
          // Narrowing from page six would land on an empty page.
          if (merged.page === undefined) merged.page = 1
          for (const [key, value] of Object.entries(merged)) {
            const empty =
              value === null ||
              // "" is a real choice for the coordinator: the students with none.
              (value === '' && key !== 'coordinator') ||
              (key === 'page' && value === 1) ||
              (key === 'sort' && value === 'newest')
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

  return { filters, setFilter }
}

/**
 * `live` while a bundle is being read: its sheets become tiles a chunk at a
 * time, and a page that waited for a manual refresh would look stuck.
 */
export function useEntries(evaluationId: string, filters: EntryFilters, live = false) {
  return useQuery({
    queryKey: [...ENTRIES_KEY, evaluationId, 'list', filters] as const,
    queryFn: () =>
      api.evaluation.listEntries({
        evaluationId,
        page: filters.page,
        pageSize: ENTRY_PAGE_SIZE,
        sort: filters.sort,
        ...(filters.kind ? { kind: filters.kind } : {}),
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.coordinator !== null ? { coordinator: filters.coordinator } : {}),
      }),
    placeholderData: (previous) => previous,
    refetchInterval: live ? 3000 : RESIGN_MS,
  })
}

export function useEntryCounts(evaluationId: string, live = false) {
  return useQuery({
    queryKey: [...ENTRIES_KEY, evaluationId, 'counts'] as const,
    queryFn: () => api.evaluation.entryCounts({ evaluationId }),
    refetchInterval: live ? 3000 : false,
  })
}

export function useEntry(evaluationId: string, entryId: string | null) {
  return useQuery({
    queryKey: [...ENTRIES_KEY, evaluationId, 'entry', entryId] as const,
    queryFn: () => api.evaluation.getEntry({ evaluationId, entryId: entryId ?? '' }),
    enabled: entryId !== null,
    refetchInterval: RESIGN_MS,
  })
}

export function useSheet(evaluationId: string, sheetId: string | null) {
  return useQuery({
    queryKey: [...ENTRIES_KEY, evaluationId, 'sheet', sheetId] as const,
    queryFn: () => api.evaluation.getSheet({ evaluationId, sheetId: sheetId ?? '' }),
    enabled: sheetId !== null,
    refetchInterval: RESIGN_MS,
  })
}

export function useStudentSearch(evaluationId: string, q: string) {
  return useQuery({
    queryKey: [...ENTRIES_KEY, evaluationId, 'students', q] as const,
    queryFn: () => api.evaluation.listStudents({ evaluationId, q, pageSize: 20 }),
    enabled: q.trim().length >= 2,
    placeholderData: (previous) => previous,
  })
}

/** The four corrections, each refreshing the tiles, the counts and the bundles. */
export function useEntryActions(evaluationId: string) {
  const queryClient = useQueryClient()
  /**
   * `gone` is the detail query of something just deleted. Its panel is
   * still open while it animates shut, and refetching it would ask for a
   * row that no longer exists: a 404, retried twice.
   */
  const refresh = async (gone?: readonly unknown[]) => {
    await queryClient.invalidateQueries({
      queryKey: [...ENTRIES_KEY, evaluationId],
      predicate: (query) => !gone || gone.some((part, index) => query.queryKey[index] !== part),
    })
    await queryClient.invalidateQueries({ queryKey: [...BATCHES_KEY, evaluationId] })
    await queryClient.invalidateQueries({ queryKey: [...RECONCILE_KEY, evaluationId] })
  }
  const detailOf = (kind: 'entry' | 'sheet', id: string) => [...ENTRIES_KEY, evaluationId, kind, id]
  return {
    removeEntry: useMutation({
      mutationFn: (entryId: string) => api.evaluation.deleteEntry({ evaluationId, entryId }),
      onSuccess: (_data, entryId) => refresh(detailOf('entry', entryId)),
    }),
    keepEntry: useMutation({
      mutationFn: (entryId: string) => api.evaluation.keepEntry({ evaluationId, entryId }),
      onSuccess: () => refresh(),
    }),
    assignSheet: useMutation({
      mutationFn: ({ sheetId, studentId }: { sheetId: string; studentId: string }) =>
        api.evaluation.assignSheet({
          evaluationId,
          sheetId,
          requestBody: { student_id: studentId },
        }),
      onSuccess: () => refresh(),
    }),
    removeSheet: useMutation({
      mutationFn: (sheetId: string) => api.evaluation.deleteSheet({ evaluationId, sheetId }),
      onSuccess: (_data, sheetId) => refresh(detailOf('sheet', sheetId)),
    }),
  }
}
