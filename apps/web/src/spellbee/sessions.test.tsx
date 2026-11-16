import type { ExamSessionDetailOut, ExamSessionOut } from '@extraschool/api-client'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { Sessions } from '../screens/Sessions'
import { anApiError, renderApp, signedInAs } from '../test-utils'
import { duration } from './SessionTable'
import { afterParam, beforeParam, sessionsExportHref, SESSION_DEFAULTS } from './sessionFilters'

function aSession(overrides: Partial<ExamSessionOut> = {}): ExamSessionOut {
  return {
    id: 's-1',
    examiner: { id: 'u-1', name: 'Asha Venkatesh', email: 'asha@school.example' },
    device_id: 'device-hall',
    scope: 'national',
    started_level: 1,
    started_at: '2026-11-10T06:30:00Z',
    ended_at: '2026-11-10T07:15:00Z',
    duration_seconds: 45 * 60,
    words: 3,
    level_1: 1,
    level_2: 2,
    plays: 4,
    ...overrides,
  }
}

function listReturns(sessions: ExamSessionOut[], total = sessions.length) {
  return vi
    .spyOn(api.spellbee, 'listSessions')
    .mockResolvedValue({ data: sessions, meta: { total, has_more: false, next_cursor: null } })
}

function detailReturns(overrides: Partial<ExamSessionDetailOut> = {}) {
  return vi.spyOn(api.spellbee, 'getSession').mockResolvedValue({
    data: {
      ...aSession(),
      words_asked: [
        {
          seq: 1,
          word: 'yacht',
          word_id: 'w-1',
          level: 1,
          plays: 2,
          asked_at: '2026-11-10T06:31:00Z',
          sync_version: 12,
        },
        {
          seq: 2,
          word: 'rhythm',
          word_id: null,
          level: 2,
          plays: 0,
          asked_at: '2026-11-10T06:33:00Z',
          sync_version: 12,
        },
      ],
      ...overrides,
    },
    meta: { request_id: null },
  })
}

function renderSessions(route = '/spell-bee/sessions') {
  signedInAs()
  return renderApp(
    <Routes>
      <Route path="/spell-bee/sessions" element={<Sessions />} />
      <Route path="/spell-bee" element={<p>word list screen</p>} />
    </Routes>,
    { route },
  )
}

describe('Sessions', () => {
  it('shows a session with its totals', async () => {
    listReturns([aSession()])
    renderSessions()

    const row = (await screen.findByText('Asha Venkatesh')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('45 min')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('L1 1 · L2 2')).toBeInTheDocument()
  })

  /**
   * The two empty states are different facts and must not share wording.
   * "No sessions yet" when a filter is hiding them sends somebody looking
   * for a contest that is sitting right there behind a date range.
   */
  it('distinguishes nothing-yet from nothing-matching', async () => {
    listReturns([])
    const { unmount } = renderSessions()
    expect(await screen.findByText(/No sessions yet/)).toBeInTheDocument()
    unmount()

    listReturns([])
    renderSessions('/spell-bee/sessions?scope=state')
    expect(await screen.findByText(/No sessions match these filters/)).toBeInTheDocument()
  })

  it('does not show a level split for a session that asked nothing', async () => {
    listReturns([aSession({ words: 0, level_1: 0, level_2: 0, plays: 0 })])
    renderSessions()

    await screen.findByText('Asha Venkatesh')
    expect(screen.queryByText(/^L1 /)).toBeNull()
  })

  it('opens the transcript when a row is clicked', async () => {
    listReturns([aSession()])
    const detail = detailReturns()
    renderSessions()

    const user = userEvent.setup()
    await user.click(await screen.findByText('Asha Venkatesh'))

    expect(await screen.findByText('yacht')).toBeInTheDocument()
    expect(screen.getByText('rhythm')).toBeInTheDocument()
    expect(detail).toHaveBeenCalledWith({ sessionId: 's-1' })
  })

  it('does not fetch a transcript before a row is opened', async () => {
    listReturns([aSession()])
    const detail = detailReturns()
    renderSessions()

    await screen.findByText('Asha Venkatesh')
    expect(detail).not.toHaveBeenCalled()
  })

  it("prefers the API's own sentence over a generic one, and offers a retry", async () => {
    // errorMessage reads `detail` first by design: the API writes it for
    // people. The fallback is for a body that carries none.
    vi.spyOn(api.spellbee, 'listSessions').mockRejectedValue(anApiError('internal_error', 500))
    renderSessions()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('stub: internal_error')
    expect(within(alert).getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })

  it('falls back to its own wording when there is no body to read', async () => {
    // A network fault, not an answer. errorMessage cannot find a detail and
    // must not leave the screen blank or say "internal error" at somebody
    // whose wifi dropped.
    vi.spyOn(api.spellbee, 'listSessions').mockRejectedValue(new TypeError('Failed to fetch'))
    renderSessions()

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i)
  })

  it('carries the filters into the query', async () => {
    const list = listReturns([])
    renderSessions('/spell-bee/sessions?scope=state&started_level=2&q=asha')

    await screen.findByText(/No sessions match/)
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'state', startedLevel: 2, q: 'asha' }),
    )
  })
})

describe('the date range', () => {
  /**
   * The API's window is half-open, so `before` has to be the start of the
   * day *after* the one picked. Sending the chosen day's own midnight makes
   * a from/to of the same date return nothing, which reads as "no sessions"
   * rather than as an off-by-one.
   */
  it('includes both ends of the range it was given', () => {
    const after = new Date(afterParam('2026-11-10') as string)
    const before = new Date(beforeParam('2026-11-10') as string)

    expect(before.getTime() - after.getTime()).toBe(24 * 60 * 60 * 1000)
    expect(after.getDate()).toBe(10)
    expect(after.getHours()).toBe(0)
  })

  it('sends nothing at all for an empty bound', () => {
    expect(afterParam('')).toBeUndefined()
    expect(beforeParam('')).toBeUndefined()
  })
})

describe('the export link', () => {
  it('carries exactly the filters on screen', () => {
    const href = sessionsExportHref(
      { ...SESSION_DEFAULTS, q: 'asha', scope: 'state', startedLevel: 2 },
      false,
    )
    const params = new URL(href, 'https://portal.example').searchParams

    expect(params.get('q')).toBe('asha')
    expect(params.get('scope')).toBe('state')
    expect(params.get('started_level')).toBe('2')
    expect(params.get('include_words')).toBeNull()
  })

  it('asks for the per-word sheet only when that is the link clicked', () => {
    const withWords = sessionsExportHref(SESSION_DEFAULTS, true)
    expect(new URL(withWords, 'https://portal.example').searchParams.get('include_words')).toBe(
      'true',
    )
  })

  it('is a bare path when nothing is filtered', () => {
    expect(sessionsExportHref(SESSION_DEFAULTS, false)).toBe('/api/exam-sessions/export')
  })
})

describe('duration', () => {
  /** Under a minute stays in seconds: "0 min" reads as a missing value. */
  it.each([
    [45, '45s'],
    [60, '1 min'],
    [45 * 60, '45 min'],
    [95 * 60, '1h 35m'],
  ])('renders %i seconds as %s', (seconds, expected) => {
    expect(duration(seconds)).toBe(expected)
  })
})
