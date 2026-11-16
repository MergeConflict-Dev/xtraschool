import { useQuery } from '@tanstack/react-query'

import { api } from '../api/client'
import { afterParam, beforeParam, SESSION_PAGE_SIZE, type SessionFilters } from './sessionFilters'

/**
 * Sessions are written by the laptops, never by this portal, so there is no
 * invalidation story here and no mutations -- only reads. A session appears
 * when an examiner's app uploads it, which no action in the browser can
 * cause.
 */
export const SESSIONS_KEY = ['exam-sessions'] as const

export function sessionsQueryKey(filters: SessionFilters) {
  return [...SESSIONS_KEY, filters] as const
}

export function useSessions(filters: SessionFilters) {
  // Narrowed before the spread: under exactOptionalPropertyTypes an
  // explicit `after: undefined` is not the same as no `after` at all, and
  // the generated client's types say so.
  const after = afterParam(filters.from)
  const before = beforeParam(filters.to)

  return useQuery({
    queryKey: sessionsQueryKey(filters),
    queryFn: () =>
      api.spellbee.listSessions({
        page: filters.page,
        pageSize: SESSION_PAGE_SIZE,
        sort: filters.sort,
        // `include_total` costs a second query, and without it the Pager
        // has no last page to draw. Worth the count on a table people page
        // through looking for one contest.
        includeTotal: true,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.examinerId ? { examinerId: filters.examinerId } : {}),
        ...(filters.scope ? { scope: filters.scope } : {}),
        ...(filters.startedLevel !== null ? { startedLevel: filters.startedLevel } : {}),
        ...(after ? { after } : {}),
        ...(before ? { before } : {}),
      }),
    // The rows stay up while the next page loads, so paging does not blink
    // the table out and jump the scroll position to the top.
    placeholderData: (previous) => previous,
  })
}

/**
 * One session's transcript, for the slide-over.
 *
 * `enabled` rather than a conditional hook: the slide-over is always
 * mounted so it can animate shut, and the query must not fire for a null id
 * on every render of the screen behind it.
 *
 * No `placeholderData` here, unlike the list. Carrying the previous
 * session's words into a newly opened panel would show one contest's
 * transcript under another's heading for as long as the fetch takes.
 */
export function useSession(sessionId: string | null) {
  return useQuery({
    queryKey: [...SESSIONS_KEY, 'detail', sessionId] as const,
    queryFn: () => api.spellbee.getSession({ sessionId: sessionId as string }),
    enabled: sessionId !== null,
  })
}
