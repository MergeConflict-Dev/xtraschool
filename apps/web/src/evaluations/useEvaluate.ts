import type { EvaluateOut, RunKind } from '@extraschool/api-client'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { api } from '../api/client'
import { RESULTS_KEY } from './useResults'

/** Every Evaluate query starts here, so a run or a mark refreshes them all. */
export const EVALUATE_KEY = ['evaluation-evaluate'] as const

/** `waiting` is pending (or to re-mark) and in the list of the run going. */
export type EntryState = 'pending' | 'waiting' | 'scored' | 'stale' | 'no_paper' | 'duplicate'
export type EntrySort =
  | 'name'
  | 'name_desc'
  | 'marks_desc'
  | 'marks_asc'
  | 'section'
  | 'section_desc'
  | 'state'
  | 'state_desc'

export interface EntryQuery {
  q: string
  state: EntryState | null
  section: string | null
  region: string | null
  school: string | null
  /** A coordinator's name; '' is the students with none; null is everyone. */
  coordinator: string | null
  sort: EntrySort
  page: number
  pageSize: number
}

const going = (data: EvaluateOut | undefined) => data?.runs[0]?.status === 'running'

export function useEvaluate(evaluationId: string, batch: number) {
  return useQuery({
    queryKey: [...EVALUATE_KEY, evaluationId, 'overview', batch],
    queryFn: () => api.evaluation.evaluateOverview({ evaluationId, batch }),
    placeholderData: keepPreviousData,
    // Every two seconds while a run is going, which is what moves the bar.
    refetchInterval: (query) => (going(query.state.data?.data) ? 2000 : false),
  })
}

export function useEntryScores(
  evaluationId: string,
  query: EntryQuery,
  { live }: { live: boolean },
) {
  const queryClient = useQueryClient()
  // The list polls only while a run is going, so its last look can be up to
  // a poll old when the run ends -- rows still "Waiting" that are marked.
  // One more look the moment it ends puts them right without a reload.
  const wasLive = useRef(live)
  useEffect(() => {
    if (wasLive.current && !live) {
      void queryClient.invalidateQueries({ queryKey: [...EVALUATE_KEY, evaluationId, 'entries'] })
    }
    wasLive.current = live
  }, [live, evaluationId, queryClient])
  return useQuery({
    queryKey: [...EVALUATE_KEY, evaluationId, 'entries', query],
    queryFn: () =>
      api.evaluation.listEntryScores({
        evaluationId,
        q: query.q || null,
        state: query.state,
        section: query.section,
        region: query.region,
        school: query.school,
        coordinator: query.coordinator,
        sort: query.sort,
        page: query.page,
        pageSize: query.pageSize,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 4000 : false,
  })
}

export function useEntryOptions(evaluationId: string) {
  return useQuery({
    queryKey: [...EVALUATE_KEY, evaluationId, 'options'],
    queryFn: () => api.evaluation.entryScoreOptions({ evaluationId }),
    staleTime: 60_000,
  })
}

export function useEvaluateActions(evaluationId: string) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: [...EVALUATE_KEY, evaluationId] })
  return {
    start: useMutation({
      mutationFn: ({ kind, batchSize }: { kind: RunKind; batchSize: number }) =>
        api.evaluation.startRun({ evaluationId, requestBody: { kind, batch_size: batchSize } }),
      onSettled: refresh,
    }),
    stop: useMutation({
      mutationFn: (runId: string) => api.evaluation.stopRun({ evaluationId, runId }),
      onSettled: refresh,
    }),
    one: useMutation({
      mutationFn: (entryId: string) => api.evaluation.evaluateEntry({ evaluationId, entryId }),
      onSettled: refresh,
    }),
    remove: useMutation({
      mutationFn: (entryIds: string[]) =>
        api.evaluation.removeMarks({ evaluationId, requestBody: { entry_ids: entryIds } }),
      onSettled: refresh,
    }),
    /** Chosen students marked again, strictly, as a run. */
    revaluate: useMutation({
      mutationFn: (entryIds: string[]) =>
        api.evaluation.revaluate({ evaluationId, requestBody: { entry_ids: entryIds } }),
      onSettled: refresh,
    }),
    /** One student marked again now, strictly. */
    revaluateOne: useMutation({
      mutationFn: (entryId: string) => api.evaluation.revaluateEntry({ evaluationId, entryId }),
      onSettled: () => {
        void refresh()
        void queryClient.invalidateQueries({ queryKey: RESULTS_KEY })
      },
    }),
  }
}
