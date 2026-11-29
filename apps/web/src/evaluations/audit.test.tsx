import type { AuditLineOut, EvaluationOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationAudit } from '../screens/EvaluationAudit'
import { aUser, renderApp, signedInAs } from '../test-utils'

const META = { request_id: null }

const CONTEST: EvaluationOut = {
  id: 'e-1',
  name: 'Drawing 2026',
  year: 2026,
  module: 'drawing',
  theme: null,
  description: null,
  status: 'open',
  finalised_at: null,
  archived_at: null,
  created_at: '2026-11-01T00:00:00Z',
  pinned: false,
}

function aLine(overrides: Partial<AuditLineOut>): AuditLineOut {
  return {
    id: 1,
    at: '2026-11-28T10:30:00Z',
    actor_id: 'u-1',
    actor_name: 'Asha Organiser',
    action: 'contest.finalised',
    what: 'Contest finalised',
    target: 'Drawing 2026',
    detail: {},
    ...overrides,
  }
}

const LINES = [
  aLine({
    id: 3,
    action: 'mark.changed',
    what: 'Mark changed',
    target: 'NILA S (ADW1002)',
    detail: { ai_total: '2.000', total: '3.500', reason: 'Colours fill the page' },
  }),
  aLine({
    id: 2,
    action: 'contest.edited',
    what: 'Contest edited',
    detail: { changed: { name: ['Drawing', 'Drawing 2026'] } },
  }),
  aLine({ id: 1 }),
]

function render({ roles = ['admin'], route = '' } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'auditOptions').mockResolvedValue({
    data: {
      actors: [{ id: 'u-1', name: 'Asha Organiser' }],
      actions: [
        { key: 'contest.finalised', label: 'Contest finalised' },
        { key: 'mark.changed', label: 'Mark changed' },
      ],
    },
    meta: META,
  })
  const lines = vi.spyOn(api.evaluation, 'auditLines').mockResolvedValue({
    data: LINES,
    meta: { request_id: null, total: 3, has_more: false, next_cursor: null },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/audit" element={<EvaluationAudit />} />
      </Route>
    </Routes>,
    { route: `/evaluations/e-1/audit${route}` },
  )
  return lines
}

describe('audit (PT-036)', () => {
  it('lists what was done, by whom, with the details in words', async () => {
    render()
    const changed = (await screen.findByText('NILA S (ADW1002)')).closest('tr') as HTMLElement
    expect(within(changed).getByText('Mark changed')).toBeVisible()
    expect(changed).toHaveTextContent('Asha Organiser')
    expect(changed).toHaveTextContent('AI total 2.000')
    expect(changed).toHaveTextContent('reason Colours fill the page')
    const edited = screen.getByText('Contest edited').closest('tr') as HTMLElement
    expect(edited).toHaveTextContent('name Drawing → Drawing 2026')
  })

  it('filters through the URL, and the CSV carries the filters', async () => {
    const lines = render()
    const user = userEvent.setup()
    await screen.findByText('NILA S (ADW1002)')

    await user.selectOptions(screen.getByLabelText('What'), 'mark')
    await waitFor(() =>
      expect(lines).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'mark', page: 1 })),
    )
    await user.selectOptions(screen.getByLabelText('Who'), 'u-1')
    await waitFor(() =>
      expect(lines).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'mark', actor: 'u-1' }),
      ),
    )
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/audit.csv?actor=u-1&action=mark',
    )
  })

  it('reads dates from a shared link', async () => {
    const lines = render({ route: '?from=2026-11-01&to=2026-11-30' })
    await screen.findByText('NILA S (ADW1002)')
    expect(lines).toHaveBeenCalledWith(
      expect.objectContaining({ from: '2026-11-01', to: '2026-11-30' }),
    )
  })

  it('tells anyone but an admin that the log is not theirs to read', async () => {
    const lines = render({ roles: ['organiser'] })
    expect(await screen.findByText(/Only an admin can read the audit log/)).toBeVisible()
    expect(lines).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: 'Download CSV' })).toBeNull()
  })
})
