import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useSearchParams } from 'react-router'

import { api } from '../api/client'

export const AUDIT_KEY = ['evaluation-audit'] as const
export const AUDIT_PAGE_SIZE = 50
/** The API serves up to 200 lines a page. */
export const AUDIT_PAGE_SIZES = [25, 50, 100, 200] as const

export interface AuditFilters {
  actor: string | null
  /** An action, or a family of them: "mark" is every mark action. */
  action: string | null
  from: string | null
  to: string | null
  q: string
  page: number
  /** Lines a page: one of AUDIT_PAGE_SIZES. */
  size: number
}

/** In the URL, so "what Asha did on the 3rd" is a link that can be sent. */
export function useAuditFilters() {
  const [params, setParams] = useSearchParams()
  const filters: AuditFilters = {
    actor: params.get('actor'),
    action: params.get('action'),
    from: params.get('from'),
    to: params.get('to'),
    q: params.get('q') ?? '',
    page: Math.max(1, Number(params.get('page') ?? '1') || 1),
    size: pageSize(params.get('size')),
  }

  const setFilter = useCallback(
    (patch: Partial<AuditFilters>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [key, value] of Object.entries(patch)) {
            if (
              value === null ||
              value === '' ||
              (key === 'page' && value === 1) ||
              (key === 'size' && value === AUDIT_PAGE_SIZE)
            )
              next.delete(key)
            else next.set(key, String(value))
          }
          // Any change but turning the page starts again at the first.
          if (!('page' in patch)) next.delete('page')
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const reset = useCallback(() => setParams(new URLSearchParams(), { replace: true }), [setParams])
  return { filters, setFilter, reset }
}

function query(filters: AuditFilters) {
  return {
    ...(filters.actor ? { actor: filters.actor } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    q: filters.q,
  }
}

function pageSize(raw: string | null): number {
  const n = Number(raw)
  return (AUDIT_PAGE_SIZES as readonly number[]).includes(n) ? n : AUDIT_PAGE_SIZE
}

/**
 * Which log: a contest's, by its id, or with `null` the platform's -- users,
 * roles, examiners' devices and the word bank, which belong to no contest.
 */
export type AuditScope = string | null

export function useAudit(scope: AuditScope, filters: AuditFilters, enabled: boolean) {
  return useQuery({
    queryKey: [...AUDIT_KEY, scope ?? 'platform', filters] as const,
    queryFn: () => {
      const asked = { ...query(filters), page: filters.page, pageSize: filters.size }
      return scope === null
        ? api.users.platformAuditLines(asked)
        : api.evaluation.auditLines({ evaluationId: scope, ...asked })
    },
    placeholderData: (previous) => previous,
    enabled,
  })
}

export function useAuditOptions(scope: AuditScope, enabled: boolean) {
  return useQuery({
    queryKey: [...AUDIT_KEY, 'options', scope ?? 'platform'] as const,
    queryFn: () =>
      scope === null
        ? api.users.platformAuditOptions()
        : api.evaluation.auditOptions({ evaluationId: scope }),
    enabled,
  })
}

/** The CSV's address, carrying the same filters. */
export function auditCsvUrl(scope: AuditScope, filters: AuditFilters): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query(filters))) {
    if (value) params.set(key, String(value))
  }
  const search = params.toString()
  const path =
    scope === null ? '/api/audit.csv' : `/api/evaluations/${encodeURIComponent(scope)}/audit.csv`
  return `${path}${search ? `?${search}` : ''}`
}
