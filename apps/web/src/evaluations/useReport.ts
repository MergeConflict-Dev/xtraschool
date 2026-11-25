import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { api } from '../api/client'
import { RESULTS_KEY } from './useResults'

export type Scope = 'class' | 'state' | 'school' | 'overall'
export type ReportStatus = 'changed' | 'accepted' | 'confirmed' | 'flagged' | 'ai_only'

/** The merged report's filters, kept in the URL so a view can be shared. */
export interface ReportFilters {
  state: string | null
  klass: number | null
  school: string | null
  status: ReportStatus | null
  flag: string | null
  q: string
  topN: number | null
  topScope: Scope
}

export const NO_FILTERS: ReportFilters = {
  state: null,
  klass: null,
  school: null,
  status: null,
  flag: null,
  q: '',
  topN: null,
  topScope: 'class',
}

const STATUSES: ReportStatus[] = ['changed', 'accepted', 'confirmed', 'flagged', 'ai_only']
const SCOPES: Scope[] = ['class', 'state', 'school', 'overall']

export function readFilters(params: URLSearchParams): ReportFilters {
  const number = (key: string) => {
    const raw = params.get(key)
    if (raw === null || raw === '') return null
    const n = Number(raw)
    return Number.isInteger(n) ? n : null
  }
  const status = params.get('status')
  const scope = params.get('top_scope')
  const topN = number('top_n')
  return {
    state: params.get('state') || null,
    klass: number('class'),
    school: params.get('school') || null,
    status: STATUSES.includes(status as ReportStatus) ? (status as ReportStatus) : null,
    flag: params.get('flag') || null,
    q: params.get('q') ?? '',
    topN: topN !== null && topN > 0 ? topN : null,
    topScope: SCOPES.includes(scope as Scope) ? (scope as Scope) : 'class',
  }
}

/** The same filters as query parameters: the API's names, for the URL and the export. */
export function filterQuery(f: ReportFilters): URLSearchParams {
  const params = new URLSearchParams()
  if (f.state) params.set('state', f.state)
  if (f.klass !== null) params.set('class', String(f.klass))
  if (f.school) params.set('school', f.school)
  if (f.status) params.set('status', f.status)
  if (f.flag) params.set('flag', f.flag)
  if (f.q) params.set('q', f.q)
  if (f.topN) {
    params.set('top_n', String(f.topN))
    params.set('top_scope', f.topScope)
  }
  return params
}

export function useReport(evaluationId: string, f: ReportFilters, page: number) {
  return useQuery({
    queryKey: [...RESULTS_KEY, evaluationId, 'report', f, page],
    queryFn: () =>
      api.evaluation.getReport({
        evaluationId,
        state: f.state,
        _class: f.klass,
        school: f.school,
        status: f.status,
        flag: f.flag,
        q: f.q || null,
        topN: f.topN,
        topScope: f.topScope,
        page,
      }),
    placeholderData: keepPreviousData,
  })
}

export function reportXlsxUrl(evaluationId: string, f: ReportFilters): string {
  const query = filterQuery(f).toString()
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/report.xlsx${query ? `?${query}` : ''}`
}
