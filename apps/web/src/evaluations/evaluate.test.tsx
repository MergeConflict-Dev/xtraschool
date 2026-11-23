import type { EntryScoreOut, EvaluateOut, EvaluationOut, RunOut } from '@extraschool/api-client'
import { toast } from '@extraschool/ui'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationEvaluate } from '../screens/EvaluationEvaluate'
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

function aRun(overrides: Partial<RunOut> = {}): RunOut {
  return {
    id: 'r-1',
    kind: 'pending',
    status: 'done',
    folder: null,
    total: 120,
    scored: 118,
    failed: 2,
    cost_usd: '0',
    provider: 'fake',
    model: 'fake-v1',
    started_by: 'Asha Organiser',
    started_at: '2026-11-23T10:00:00Z',
    finished_at: '2026-11-23T10:05:00Z',
    stop_reason: null,
    failures: [
      {
        entry_id: 'x-1',
        student: 'ARUN P',
        reg_no: 'ADW1004',
        error: 'No paper is set for VII - B.',
      },
    ],
    ...overrides,
  }
}

function anOverview(overrides: Partial<EvaluateOut> = {}): EvaluateOut {
  return {
    counts: { entries: 200, pending: 120, scored: 60, stale: 0, no_paper: 12, duplicate: 8 },
    pending: { entries: 120, sheets: 134, cost_usd: '0' },
    stale: { entries: 0, sheets: 0, cost_usd: '0' },
    unmarked_classes: ['Class VII'],
    provider: 'fake',
    model: 'fake-v1',
    stand_in: true,
    cap_usd: '50',
    runs: [],
    ...overrides,
  }
}

const ROW: EntryScoreOut = {
  entry_id: 'en-1',
  student: 'DHANISH A',
  reg_no: 'ADW1001',
  class_label: 'I - A1',
  school: 'ACHYUTA PUBLIC SCHOOL',
  sheets: 1,
  state: 'pending',
  paper: 'Classes I-III',
  out_of: 10,
  total: null,
  flags: [],
  marked_version: null,
}

function render(overview: EvaluateOut, { roles = ['organiser'], rows = [ROW] } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'evaluateOverview').mockResolvedValue({ data: overview, meta: META })
  vi.spyOn(api.evaluation, 'listEntryScores').mockResolvedValue({
    data: rows,
    meta: { ...META, next_cursor: null, has_more: false, total: rows.length },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/evaluate" element={<EvaluationEvaluate />} />
      </Route>
    </Routes>,
    { route: '/evaluations/e-1/evaluate' },
  )
}

describe('evaluate (PT-023)', () => {
  it('quotes the pending sheets before anything starts', async () => {
    render(anOverview())
    expect(await screen.findByText('120 submissions are waiting')).toBeVisible()
    expect(screen.getByText(/134 sheets to the scorer, about/)).toHaveTextContent('$0.00')
    expect(screen.getByText(/Stand-in marks/)).toBeVisible()
    expect(screen.getByRole('group', { name: 'Marking so far' })).toHaveTextContent(
      "Can't be marked yet20",
    )
    expect(screen.getByText(/from Class VII, which sits no paper/)).toBeVisible()
  })

  it('asks before starting, then starts a run', async () => {
    const start = vi
      .spyOn(api.evaluation, 'startRun')
      .mockResolvedValue({ data: aRun({ status: 'running', scored: 0, failed: 0 }), meta: META })
    render(anOverview())
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Evaluate 120 pending' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Mark 120 submissions?' })
    expect(dialog).toHaveTextContent('134 sheets go to fake-v1')
    expect(start).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Start marking' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ evaluationId: 'e-1', requestBody: { kind: 'pending' } }),
    )
  })

  it('shows a run going, and stops it', async () => {
    const stop = vi
      .spyOn(api.evaluation, 'stopRun')
      .mockResolvedValue({ data: aRun({ status: 'stopped' }), meta: META })
    render(anOverview({ runs: [aRun({ status: 'running', scored: 34, failed: 0, failures: [] })] }))

    expect(await screen.findByRole('heading', { name: 'Marking…' })).toBeVisible()
    expect(screen.getByRole('progressbar', { name: 'Marked so far' })).toHaveAttribute(
      'aria-valuenow',
      '34',
    )
    expect(screen.getByRole('button', { name: 'Evaluate 120 pending' })).toBeDisabled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(stop).toHaveBeenCalledWith({ evaluationId: 'e-1', runId: 'r-1' }))
  })

  it('says why sheets were not marked', async () => {
    render(anOverview({ runs: [aRun()] }))
    expect(await screen.findByRole('heading', { name: 'Last run finished' })).toBeVisible()
    expect(screen.getByText(/118 of 120/)).toBeVisible()
    expect(screen.getByText('Why 2 sheets were not marked')).toBeVisible()
    expect(screen.getByText(/No paper is set for VII - B/)).toBeInTheDocument()
  })

  it('offers to re-mark sheets marked on an earlier version', async () => {
    const start = vi
      .spyOn(api.evaluation, 'startRun')
      .mockResolvedValue({ data: aRun({ kind: 'stale' }), meta: META })
    render(
      anOverview({
        counts: { entries: 60, pending: 0, scored: 48, stale: 12, no_paper: 0, duplicate: 0 },
        pending: { entries: 0, sheets: 0, cost_usd: '0' },
        stale: { entries: 12, sheets: 12, cost_usd: '0' },
      }),
    )
    const user = userEvent.setup()
    expect(
      await screen.findByText('12 sheets were marked on an earlier version of the paper'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Evaluate 0 pending' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Re-evaluate 12' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Re-mark 12 submissions?' })
    await user.click(within(dialog).getByRole('button', { name: 'Re-evaluate' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ evaluationId: 'e-1', requestBody: { kind: 'stale' } }),
    )
  })

  it('marks one student now from Check a student', async () => {
    const one = vi.spyOn(api.evaluation, 'evaluateEntry').mockResolvedValue({
      data: { entry_id: 'en-1', total: '7.500', flags: [], new: true },
      meta: META,
    })
    const said = vi.spyOn(toast, 'success')
    render(anOverview())
    const row = (await screen.findByText('DHANISH A')).closest('tr')!
    expect(within(row).getByText('Waiting')).toBeVisible()

    await userEvent.setup().click(within(row).getByRole('button', { name: 'Evaluate now' }))
    await waitFor(() => expect(one).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-1' }))
    await waitFor(() => expect(said).toHaveBeenCalledWith('DHANISH A: 7.5 / 10.'))
  })

  it('is read-only for a viewer', async () => {
    render(anOverview(), { roles: ['viewer'] })
    expect(await screen.findByRole('button', { name: 'View' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Evaluate 120 pending/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Evaluate now' })).toBeNull()
  })
})
