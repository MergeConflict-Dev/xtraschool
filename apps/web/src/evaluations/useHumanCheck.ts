import type { ReviewOut, RuleIn } from '@extraschool/api-client'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { EVALUATE_KEY } from './useEvaluate'
import { RESULTS_KEY } from './useResults'

/** Every Human check query starts here, so a decision refreshes them all. */
export const HUMAN_CHECK_KEY = ['evaluation-human-check'] as const

export type Show = 'to_check' | 'flagged' | 'checked' | 'all'
export type Why = 'top' | 'ai_flag' | 'sample'
export type Sort = 'score' | 'name' | 'school'

export interface QueueQuery {
  show: Show
  why: Why | null
  q: string
  sort: Sort
  page: number
  /** One batch (marking run) only: Evaluate's "Check this batch". */
  run: string | null
  /** A coordinator's name; '' is the students with none; null is everyone. */
  coordinator: string | null
}

export function useHumanCheck(evaluationId: string) {
  return useQuery({
    queryKey: [...HUMAN_CHECK_KEY, evaluationId, 'summary'],
    queryFn: () => api.evaluation.humanCheckSummary({ evaluationId }),
  })
}

export function useQueue(
  evaluationId: string,
  { show, why, q, sort, page, run, coordinator }: QueueQuery,
) {
  return useQuery({
    queryKey: [
      ...HUMAN_CHECK_KEY,
      evaluationId,
      'queue',
      show,
      why,
      q,
      sort,
      page,
      run,
      coordinator,
    ],
    queryFn: () =>
      api.evaluation.humanCheckQueue({
        evaluationId,
        show,
        why,
        q: q || null,
        sort,
        page,
        run,
        coordinator,
      }),
    placeholderData: keepPreviousData,
  })
}

export function useReview(evaluationId: string, entryId: string | null) {
  return useQuery({
    queryKey: [...HUMAN_CHECK_KEY, evaluationId, 'review', entryId],
    queryFn: () => api.evaluation.getReview({ evaluationId, entryId: entryId ?? '' }),
    enabled: entryId !== null,
  })
}

export function useHumanCheckActions(evaluationId: string) {
  const queryClient = useQueryClient()
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: [...HUMAN_CHECK_KEY, evaluationId] }),
      queryClient.invalidateQueries({ queryKey: [...EVALUATE_KEY, evaluationId] }),
      queryClient.invalidateQueries({ queryKey: [...RESULTS_KEY, evaluationId] }),
    ])
  // The answer to a decision is the submission as it now stands: put it
  // straight into the cache, so the marks panel does not flash back.
  const settle = (response: { data: ReviewOut }) => {
    queryClient.setQueryData(
      [...HUMAN_CHECK_KEY, evaluationId, 'review', response.data.card.entry_id],
      response,
    )
  }
  return {
    accept: useMutation({
      mutationFn: ({ entryId, aiResultId }: { entryId: string; aiResultId: string }) =>
        api.evaluation.acceptMarks({
          evaluationId,
          entryId,
          requestBody: { ai_result_id: aiResultId },
        }),
      onSuccess: settle,
      onSettled: refresh,
    }),
    save: useMutation({
      mutationFn: ({
        entryId,
        aiResultId,
        marks,
        reason,
      }: {
        entryId: string
        aiResultId: string
        marks: Record<string, string>
        reason: string
      }) =>
        api.evaluation.saveMarks({
          evaluationId,
          entryId,
          requestBody: { ai_result_id: aiResultId, marks, reason: reason || null },
        }),
      onSuccess: settle,
      onSettled: refresh,
    }),
    flag: useMutation({
      mutationFn: ({
        entryId,
        aiResultId,
        note,
      }: {
        entryId: string
        aiResultId: string
        note: string
      }) =>
        api.evaluation.flagEntry({
          evaluationId,
          entryId,
          requestBody: { ai_result_id: aiResultId, note },
        }),
      onSuccess: settle,
      onSettled: refresh,
    }),
    acceptAll: useMutation({
      mutationFn: () => api.evaluation.acceptAll({ evaluationId }),
      onSettled: refresh,
    }),
    confirmRest: useMutation({
      mutationFn: () => api.evaluation.bulkConfirm({ evaluationId }),
      onSettled: refresh,
    }),
    setRule: useMutation({
      mutationFn: (rule: RuleIn) =>
        api.evaluation.setHumanCheckRule({ evaluationId, requestBody: rule }),
      onSettled: refresh,
    }),
  }
}
