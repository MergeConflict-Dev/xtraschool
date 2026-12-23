import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { api } from '../api/client'
import { downloadPdf } from './download'

/** Every Results query starts here; a human-check decision refreshes them. */
export const RESULTS_KEY = ['evaluation-results'] as const

export type RankBy = 'class' | 'state' | 'overall'

export interface ResultsQuery {
  paper: string | null
  rankBy: RankBy
  q: string
  /** A class number (10 is Class X, -2 is LKG); null is every class. */
  klass: number | null
  /** A coordinator's name; '' is the students with none; null is everyone. */
  coordinator: string | null
  /** rank, student, class, total, ai, status, or mark:<criterion key>. */
  sort: string
  dir: 'asc' | 'desc'
  page: number
}

export function useResults(
  evaluationId: string,
  { paper, rankBy, q, klass, coordinator, sort, dir, page }: ResultsQuery,
) {
  return useQuery({
    queryKey: [...RESULTS_KEY, evaluationId, paper, rankBy, q, klass, coordinator, sort, dir, page],
    queryFn: () =>
      api.evaluation.getResults({
        evaluationId,
        paper,
        rankBy,
        q: q || null,
        _class: klass,
        coordinator,
        sort,
        dir,
        page,
      }),
    placeholderData: keepPreviousData,
  })
}

/** Every paper, a sheet each. A plain link: the browser downloads it with the session cookie. */
export function resultsXlsxUrl(evaluationId: string, rankBy: RankBy): string {
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/results.xlsx?rank_by=${rankBy}`
}

/** One student's final marks, criterion by criterion, as a PDF to print. */
export function downloadResultPdf(evaluationId: string, entryId: string, rankBy: RankBy) {
  return downloadPdf(
    `/api/evaluations/${encodeURIComponent(evaluationId)}/results/${encodeURIComponent(entryId)}/pdf?rank_by=${rankBy}`,
    'result.pdf',
  )
}
