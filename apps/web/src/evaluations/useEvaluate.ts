import type { EvaluateOut, RunKind } from '@extraschool/api-client'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'

/** Every Evaluate query starts here, so a run or a mark refreshes them all. */
export const EVALUATE_KEY = ['evaluation-evaluate'] as const

export type EntryState = 'pending' | 'scored' | 'stale' | 'no_paper' | 'duplicate'

const going = (data: EvaluateOut | undefined) => data?.runs[0]?.status === 'running'

export function useEvaluate(evaluationId: string) {
  return useQuery({
    queryKey: [...EVALUATE_KEY, evaluationId, 'overview'],
    queryFn: () => api.evaluation.evaluateOverview({ evaluationId }),
    // Every two seconds while a run is going, which is what moves the bar.
    refetchInterval: (query) => (going(query.state.data?.data) ? 2000 : false),
  })
}

export function useEntryScores(
  evaluationId: string,
  { q, state, page }: { q: string; state: EntryState | null; page: number },
  { live }: { live: boolean },
) {
  return useQuery({
    queryKey: [...EVALUATE_KEY, evaluationId, 'entries', q, state, page],
    queryFn: () => api.evaluation.listEntryScores({ evaluationId, q: q || null, state, page }),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 4000 : false,
  })
}

export function useEvaluateActions(evaluationId: string) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: [...EVALUATE_KEY, evaluationId] })
  return {
    start: useMutation({
      mutationFn: (kind: RunKind) =>
        api.evaluation.startRun({ evaluationId, requestBody: { kind } }),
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
  }
}
