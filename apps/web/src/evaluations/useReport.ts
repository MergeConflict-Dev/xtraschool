import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { api } from '../api/client'
import { downloadPdf } from './download'
import { RESULTS_KEY } from './useResults'

export type Scope = 'class' | 'state' | 'school' | 'overall'
export type ReportStatus = 'changed' | 'accepted' | 'confirmed' | 'flagged' | 'ai_only'
export type ReportSort =
  | 'rank'
  | 'name'
  | 'school'
  | 'class'
  | 'paper'
  | 'final'
  | 'ai'
  | 'change'
  | 'flags'
  | 'checked_by'
  | 'status'

/** A clicked column header: which column, which way. */
export interface ReportOrder {
  sort: ReportSort
  dir: 'asc' | 'desc'
}

export const RANK_ORDER: ReportOrder = { sort: 'rank', dir: 'asc' }

/** The merged report's filters, kept in the URL so a view can be shared. */
export interface ReportFilters {
  state: string | null
  klass: number | null
  school: string | null
  /** A coordinator's name; '' is the students with none; null is everyone. */
  coordinator: string | null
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
  coordinator: null,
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
    coordinator: params.get('coordinator'),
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
  if (f.coordinator !== null) params.set('coordinator', f.coordinator)
  if (f.status) params.set('status', f.status)
  if (f.flag) params.set('flag', f.flag)
  if (f.q) params.set('q', f.q)
  if (f.topN) {
    params.set('top_n', String(f.topN))
    params.set('top_scope', f.topScope)
  }
  return params
}

export function useReport(
  evaluationId: string,
  f: ReportFilters,
  page: number,
  order: ReportOrder = RANK_ORDER,
) {
  return useQuery({
    queryKey: [...RESULTS_KEY, evaluationId, 'report', f, order, page],
    queryFn: () =>
      api.evaluation.getReport({
        evaluationId,
        state: f.state,
        _class: f.klass,
        school: f.school,
        coordinator: f.coordinator,
        status: f.status,
        flag: f.flag,
        q: f.q || null,
        topN: f.topN,
        topScope: f.topScope,
        sort: order.sort,
        dir: order.dir,
        page,
      }),
    placeholderData: keepPreviousData,
  })
}

export function reportXlsxUrl(evaluationId: string, f: ReportFilters): string {
  const query = filterQuery(f).toString()
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/report.xlsx${query ? `?${query}` : ''}`
}

export function reportPdfUrl(evaluationId: string, f: ReportFilters): string {
  const query = filterQuery(f).toString()
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/report.pdf${query ? `?${query}` : ''}`
}

/**
 * PT-033. Fetched rather than linked, so a refusal -- a view too big to
 * print -- comes back as the server's sentence instead of a saved file of
 * JSON. Throws an Error whose message is meant for the user.
 */
export function downloadReportPdf(evaluationId: string, f: ReportFilters): Promise<void> {
  return downloadPdf(reportPdfUrl(evaluationId, f), 'merged report.pdf')
}
