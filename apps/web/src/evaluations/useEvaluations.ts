import type { EvaluationOut } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { EVALUATION_PAGE_SIZE, type EvaluationFilters } from './evaluationFilters'

export const EVALUATIONS_KEY = ['evaluations'] as const

export function evaluationsQueryKey(filters: EvaluationFilters) {
  return [...EVALUATIONS_KEY, filters] as const
}

export function useEvaluations(filters: EvaluationFilters) {
  return useQuery({
    queryKey: evaluationsQueryKey(filters),
    queryFn: () =>
      api.evaluation.listEvaluations({
        page: filters.page,
        pageSize: EVALUATION_PAGE_SIZE,
        sort: filters.sort,
        includeTotal: true,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.year !== null ? { year: filters.year } : {}),
        ...(filters.module ? { module: filters.module } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      }),
    placeholderData: (previous) => previous,
  })
}

/**
 * Pinned, then recently opened.
 *
 * Its own key rather than a child of EVALUATIONS_KEY: it answers a
 * different question and a filter change must not refetch it. Pinning does
 * invalidate it, which is the one write that changes what it says.
 */
export const SHORTLIST_KEY = ['evaluation-shortlist'] as const

export function useShortlist() {
  return useQuery({
    queryKey: SHORTLIST_KEY,
    queryFn: () => api.evaluation.shortlist(),
    staleTime: 30_000,
  })
}

export function useSetPinned() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ evaluation, pinned }: { evaluation: EvaluationOut; pinned: boolean }) =>
      pinned
        ? api.evaluation.pin({ evaluationId: evaluation.id })
        : api.evaluation.unpin({ evaluationId: evaluation.id }),
    // Both lists carry the pin, so both are stale after one click.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
    },
  })
}

/** One contest. Fetching it is also what makes it "recent" for this reader. */
export function useEvaluation(evaluationId: string) {
  return useQuery({
    queryKey: [...EVALUATIONS_KEY, 'one', evaluationId] as const,
    queryFn: () => api.evaluation.getEvaluation({ evaluationId }),
  })
}

export const FOLDERS_KEY = ['evaluation-folders'] as const

export function useFolderTree(evaluationId: string) {
  return useQuery({
    queryKey: [...FOLDERS_KEY, evaluationId] as const,
    queryFn: () => api.evaluation.getTree({ evaluationId }),
  })
}

export type LifecycleVerb = 'finalise' | 'archive' | 'reopen'

/**
 * Finalise, archive, reopen.
 *
 * One hook for the three because they share everything but the endpoint:
 * each changes the status, each changes what the list and the shortlist
 * say, and each answers with the contest as it now stands.
 */
export function useLifecycle(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (verb: LifecycleVerb) => api.evaluation[verb]({ evaluationId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
    },
  })
}
