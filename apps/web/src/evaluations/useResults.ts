import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { api } from '../api/client'

/** Every Results query starts here; a human-check decision refreshes them. */
export const RESULTS_KEY = ['evaluation-results'] as const

export type RankBy = 'class' | 'state' | 'overall'

export interface ResultsQuery {
  paper: string | null
  rankBy: RankBy
  q: string
  page: number
}

export function useResults(evaluationId: string, { paper, rankBy, q, page }: ResultsQuery) {
  return useQuery({
    queryKey: [...RESULTS_KEY, evaluationId, paper, rankBy, q, page],
    queryFn: () => api.evaluation.getResults({ evaluationId, paper, rankBy, q: q || null, page }),
    placeholderData: keepPreviousData,
  })
}

/** Every paper, a sheet each. A plain link: the browser downloads it with the session cookie. */
export function resultsXlsxUrl(evaluationId: string, rankBy: RankBy): string {
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/results.xlsx?rank_by=${rankBy}`
}
