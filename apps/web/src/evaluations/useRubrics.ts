import type { PaperIn } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'

/** Every paper query starts here, so one save refreshes them all. */
export const RUBRICS_KEY = ['evaluation-rubrics'] as const

export function useRubrics(evaluationId: string) {
  return useQuery({
    queryKey: [...RUBRICS_KEY, evaluationId],
    queryFn: () => api.evaluation.listRubrics({ evaluationId }),
  })
}

export function useRubricActions(evaluationId: string) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: [...RUBRICS_KEY, evaluationId] })
  return {
    loadStandard: useMutation({
      mutationFn: () => api.evaluation.loadStandardRubrics({ evaluationId }),
      onSuccess: refresh,
    }),
    create: useMutation({
      mutationFn: (paper: PaperIn) =>
        api.evaluation.createRubric({ evaluationId, requestBody: paper }),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: ({ rubricId, paper }: { rubricId: string; paper: PaperIn }) =>
        api.evaluation.updateRubric({ evaluationId, rubricId, requestBody: paper }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (rubricId: string) => api.evaluation.deleteRubric({ evaluationId, rubricId }),
      onSuccess: refresh,
    }),
  }
}
