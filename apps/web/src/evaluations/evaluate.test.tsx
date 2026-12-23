import type {
  EntryScoreOut,
  EvaluateOut,
  EvaluationOut,
  QuoteOut,
  ReviewOut,
  RunOut,
} from '@extraschool/api-client'
import { toast } from '@extraschool/ui'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
    sheets: 134,
    quoted_usd: '0',
    cost_usd: '0',
    provider: 'fake',
    model: 'fake-v1',
    started_by: 'Asha Organiser',
    started_at: '2026-11-23T10:00:00Z',
    finished_at: '2026-11-23T10:05:00Z',
    stop_reason: null,
    last_progress_at: '2026-11-23T10:05:00Z',
    stalled: false,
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

/** One batch when it all fits, else the first `next` and the rest after. */
function aQuote(entries: number, sheets: number, cost = '0', next = entries): QuoteOut {
  const nextSheets = next === entries ? sheets : next
  return {
    entries,
    sheets,
    cost_usd: cost,
    next_batch: {
      entries: next,
      sheets: nextSheets,
      cost_usd: ((Number(cost) * nextSheets) / Math.max(sheets, 1)).toFixed(2),
    },
    batches: entries === 0 ? 0 : Math.ceil(entries / next),
  }
}

type Counts = EvaluateOut['counts']

function counts(overrides: Partial<Counts> = {}): Counts {
  return {
    entries: 200,
    pending: 80,
    scored: 100,
    stale: 0,
    no_paper: 12,
    duplicate: 8,
    waiting: 0,
    ...overrides,
  }
}

function anOverview(overrides: Partial<EvaluateOut> = {}): EvaluateOut {
  return {
    counts: counts(),
    batch_size: 500,
    batch_sizes: [100, 250, 500, 1000],
    pending: aQuote(80, 94),
    stale: aQuote(0, 0),
    unmarked_classes: ['Class VII'],
    provider: 'fake',
    model: 'fake-v1',
    stand_in: true,
    cap_usd: '50',
    inr_per_usd: '88',
    runs: [],
    spent_usd: '0',
    to_mark: { entries: 0, sheets: 0, cost_usd: '0' },
    page_usd: '0.005',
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
  checked: false,
}

const MARKED: EntryScoreOut = {
  ...ROW,
  entry_id: 'en-2',
  student: 'NILA S',
  reg_no: 'ADW1002',
  state: 'scored',
  total: '4.500',
  marked_version: 1,
}

const REVIEW: ReviewOut = {
  card: {
    entry_id: 'en-2',
    student: 'NILA S',
    reg_no: 'ADW1002',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
    sheets: 1,
    ai_total: '4.500',
    final_total: '4.500',
    out_of: 10,
    rank: 1,
    rank_in: 'Class I',
    why: ['top'],
    ai_flags: [],
    status: 'to_check',
  },
  ai_result_id: 'ai-1',
  paper: 'Classes I-III',
  version: 1,
  provider: 'gemini',
  model: 'gemini-3.5-flash',
  note: 'Neat tracing; gaps in the sky.',
  confidence: 0.9,
  criteria: [
    {
      key: 'tracing',
      name: 'Proper tracing and joining',
      max: 5,
      guide: '',
      ai_mark: '3.000',
      ai_reason: 'Lines mostly joined.',
      final_mark: '3.000',
    },
    {
      key: 'colour',
      name: 'Colouring without leaving gaps',
      max: 5,
      guide: '',
      ai_mark: '1.500',
      ai_reason: 'Large gaps in the sky.',
      final_mark: '1.500',
    },
  ],
  reason: null,
  history: [],
}

function render(
  overview: EvaluateOut,
  { roles = ['organiser'], rows = [ROW], route = '/evaluations/e-1/evaluate' } = {},
) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'evaluateOverview').mockResolvedValue({ data: overview, meta: META })
  vi.spyOn(api.evaluation, 'entryScoreOptions').mockResolvedValue({
    data: {
      sections: [{ rubric_id: 'rb-1', name: 'Classes I-III' }],
      regions: ['TAMIL NADU'],
      schools: ['ACHYUTA PUBLIC SCHOOL'],
      coordinators: ['RAVI KUMAR', ''],
    },
    meta: META,
  })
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
    { route },
  )
}

describe('evaluate (PT-023)', () => {
  beforeEach(() => localStorage.clear())

  it('shows the figures and what to put right', async () => {
    render(anOverview())
    expect(await screen.findByText(/entries are pending/)).toHaveTextContent(
      '80 entries are pending',
    )
    expect(screen.getByText(/Stand-in marks/)).toBeVisible()
    const figures = screen.getByRole('group', { name: 'Marking so far' })
    expect(figures).toHaveTextContent('Total entries200')
    expect(figures).toHaveTextContent('Marked10050%')
    expect(figures).toHaveTextContent("Can't be marked20")
    expect(screen.getByText(/from Class VII, which has no section/)).toBeVisible()
  })

  it('quotes in rupees and asks before starting a batch', async () => {
    const start = vi
      .spyOn(api.evaluation, 'startRun')
      .mockResolvedValue({ data: aRun({ status: 'running', scored: 0, failed: 0 }), meta: META })
    render(
      anOverview({
        counts: counts({ entries: 20000, pending: 20000, scored: 0, no_paper: 0, duplicate: 0 }),
        pending: aQuote(20000, 20000, '80.00', 500),
        stand_in: false,
      }),
    )
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Evaluate next 500' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Mark the next 500 submissions?',
    })
    // $2.00 at 88 to the dollar; all of it, $80.00.
    expect(dialog).toHaveTextContent('500 sheets go to the AI, for about ₹176')
    expect(dialog).toHaveTextContent('40 batches of up to 500, about ₹7,040 in all')
    expect(dialog).toHaveTextContent(
      'You can stop the batch at any point; what is marked by then stays marked. A batch stops itself at 500 sheets.',
    )
    expect(start).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Start marking' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { kind: 'pending', batch_size: 500 },
      }),
    )
  })

  it('shows how far a batch has got, and stops it', async () => {
    const stop = vi
      .spyOn(api.evaluation, 'stopRun')
      .mockResolvedValue({ data: aRun({ status: 'stopped' }), meta: META })
    render(
      anOverview({
        runs: [
          aRun({
            status: 'running',
            total: 500,
            scored: 212,
            failed: 0,
            failures: [],
            started_at: '2026-11-23T10:00:00Z',
            last_progress_at: '2026-11-23T10:02:00Z',
          }),
        ],
      }),
    )

    expect(await screen.findByText('Marking a batch')).toBeVisible()
    expect(screen.getByText(/of 500 marked/)).toHaveTextContent('212 of 500 marked')
    expect(screen.getByText('42%')).toBeVisible()
    expect(screen.getByText(/A batch stops itself at 500 sheets\./)).toBeVisible()
    expect(screen.getByText(/minutes left/)).toHaveTextContent('About 3 minutes left')
    expect(screen.getByRole('progressbar', { name: 'Marked so far' })).toHaveAttribute(
      'aria-valuenow',
      '212',
    )
    expect(screen.getByRole('button', { name: 'Evaluate 80 pending' })).toBeDisabled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(stop).toHaveBeenCalledWith({ evaluationId: 'e-1', runId: 'r-1' }))
  })

  it('says when a batch has stopped moving, and how to carry on', async () => {
    render(
      anOverview({
        runs: [aRun({ status: 'running', scored: 34, failed: 0, failures: [], stalled: true })],
      }),
    )
    expect(await screen.findByText('Marking has stopped moving')).toBeVisible()
    expect(screen.getByText(/most likely stopped/)).toHaveTextContent(
      /Stop it, then press Evaluate/,
    )
  })

  it('asks what next once a batch is done: check it, or mark the next', async () => {
    render(anOverview({ runs: [aRun()] }))
    const user = userEvent.setup()
    expect(await screen.findByText(/Batch finished/)).toHaveTextContent(
      'Batch finished: 118 of 120 marked',
    )
    expect(screen.getByRole('link', { name: /Check this batch/ })).toHaveAttribute(
      'href',
      '/evaluations/e-1/human-check?run=r-1',
    )
    await user.click(screen.getByRole('button', { name: /Evaluate the last 80/ }))
    expect(await screen.findByRole('alertdialog', { name: 'Mark 80 submissions?' })).toBeVisible()
  })

  it('remembers the answer, then shows the last run as a line', async () => {
    render(anOverview({ runs: [aRun()] }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Decide later' }))
    expect(screen.queryByText(/Batch finished/)).toBeNull()
    expect(screen.getByText('Last run finished')).toBeVisible()
    expect(screen.getByText('Why 2 sheets were not marked')).toBeVisible()
    expect(localStorage.getItem('es-evaluate-decided:e-1')).toBe('["r-1"]')
    // Batches so far: whether each one finished, not what kind it was.
    const batches = screen.getByRole('columnheader', { name: 'Status' }).closest('table')!
    expect(within(batches).getByText('Completed')).toBeVisible()
  })

  it('offers to re-mark sheets marked on an earlier version', async () => {
    const start = vi
      .spyOn(api.evaluation, 'startRun')
      .mockResolvedValue({ data: aRun({ kind: 'stale' }), meta: META })
    render(
      anOverview({
        counts: counts({
          entries: 60,
          pending: 0,
          scored: 48,
          stale: 12,
          no_paper: 0,
          duplicate: 0,
        }),
        pending: aQuote(0, 0),
        stale: aQuote(12, 12),
      }),
    )
    const user = userEvent.setup()
    expect(
      await screen.findByText('12 sheets were marked on an earlier version of the section'),
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Re-mark 12' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Re-mark 12 submissions?' })
    await user.click(within(dialog).getByRole('button', { name: 'Re-mark' }))
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { kind: 'stale', batch_size: 500 },
      }),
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
    expect(within(row).getByText('Pending')).toBeVisible()
    expect(within(row).getByText('Not marked')).toBeVisible()
    expect(within(row).getByRole('checkbox')).toBeDisabled()

    await userEvent.setup().click(within(row).getByRole('button', { name: 'Evaluate' }))
    await waitFor(() => expect(one).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-1' }))
    await waitFor(() => expect(said).toHaveBeenCalledWith('DHANISH A: 7.5 / 10.'))
  })

  it('lists by tab, a page at a time', async () => {
    render(anOverview())
    const user = userEvent.setup()
    await screen.findByText('DHANISH A')
    const list = vi.spyOn(api.evaluation, 'listEntryScores')
    expect(screen.getByRole('tab', { name: /Marked/ })).toHaveTextContent('Marked100')
    await user.click(screen.getByRole('tab', { name: /Marked/ }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: 'scored', page: 1, pageSize: 25, sort: 'name' }),
      ),
    )
  })

  it('sorts by a column header: marks highest first, then turned round', async () => {
    render(anOverview())
    const user = userEvent.setup()
    const table = await screen.findByRole('table')
    const list = vi.spyOn(api.evaluation, 'listEntryScores')
    expect(screen.queryByRole('button', { name: 'Sort' })).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: 'Marks' }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'marks_desc' })),
    )
    await user.click(within(table).getByRole('button', { name: 'Marks' }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'marks_asc' })),
    )
    await user.click(within(table).getByRole('button', { name: 'Section' }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'section', page: 1 })),
    )
    await user.click(within(table).getByRole('button', { name: 'Section' }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'section_desc' })),
    )
    expect(within(table).getByRole('columnheader', { name: 'Section' })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
  })

  it('refreshes the list when a batch ends, so no row is left "Waiting"', async () => {
    const running = anOverview({ runs: [aRun({ status: 'running', scored: 0, failed: 0 })] })
    render(running, { rows: [{ ...ROW, state: 'waiting' }] })
    const overview = vi.spyOn(api.evaluation, 'evaluateOverview')
    const list = vi.spyOn(api.evaluation, 'listEntryScores')
    const row = () => screen.getByText('DHANISH A').closest('tr')!
    await waitFor(() => expect(row()).toHaveTextContent('Waiting'))
    // The batch ends between two looks at the list.
    list.mockResolvedValue({
      data: [{ ...ROW, state: 'scored', total: '6.000' }],
      meta: { ...META, next_cursor: null, has_more: false, total: 1 },
    })
    overview.mockResolvedValue({ data: anOverview(), meta: META })
    await waitFor(() => expect(row()).toHaveTextContent('Marked'), { timeout: 5000 })
  })

  it('removes the evaluation of the ticked students', async () => {
    const remove = vi
      .spyOn(api.evaluation, 'removeMarks')
      .mockResolvedValue({ data: { count: 1 }, meta: META })
    render(anOverview(), { rows: [ROW, MARKED] })
    const user = userEvent.setup()
    const row = (await screen.findByText('NILA S')).closest('tr')!
    expect(row).toHaveTextContent('4.5 / 10')
    await user.click(within(row).getByRole('checkbox', { name: 'Select NILA S' }))
    expect(screen.getByText('1 student selected')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Remove evaluation for 1' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Remove the evaluation of NILA S?',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Remove evaluation' }))
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { entry_ids: ['en-2'] },
      }),
    )
  })

  it('re-evaluates the ticked students strictly, after quoting it', async () => {
    const revaluate = vi
      .spyOn(api.evaluation, 'revaluate')
      .mockResolvedValue({ data: aRun({ kind: 'revaluate', status: 'running' }), meta: META })
    render(anOverview(), { rows: [ROW, MARKED] })
    const user = userEvent.setup()
    const row = (await screen.findByText('NILA S')).closest('tr')!
    await user.click(within(row).getByRole('checkbox', { name: 'Select NILA S' }))

    await user.click(screen.getByRole('button', { name: 'Re-evaluate 1' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Re-evaluate NILA S strictly?',
    })
    // One page at $0.005, at 88 to the dollar.
    expect(dialog).toHaveTextContent('About ₹0.44.')
    expect(dialog).toHaveTextContent('keeps its current marks until the new ones arrive')
    await user.click(within(dialog).getByRole('button', { name: 'Re-evaluate' }))
    await waitFor(() =>
      expect(revaluate).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { entry_ids: ['en-2'] },
      }),
    )
  })

  it('re-evaluates one student from their row and says what changed', async () => {
    const success = vi.spyOn(toast, 'success')
    const one = vi.spyOn(api.evaluation, 'revaluateEntry').mockResolvedValue({
      data: { entry_id: 'en-2', total: '3.000', flags: [], new: true },
      meta: META,
    })
    render(anOverview(), { rows: [ROW, MARKED] })
    const user = userEvent.setup()
    const row = (await screen.findByText('NILA S')).closest('tr')!
    // Only a marked row offers it.
    const pending = screen.getByText('DHANISH A').closest('tr')!
    expect(within(pending).queryByRole('button', { name: 'Re-evaluate' })).toBeNull()

    await user.click(within(row).getByRole('button', { name: 'Re-evaluate' }))
    await waitFor(() => expect(one).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-2' }))
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith('NILA S re-evaluated strictly: 4.5 → 3 / 10.'),
    )
  })

  it('says why a checked student has no Re-evaluate or Remove', async () => {
    render(anOverview(), {
      rows: [{ ...MARKED, checked: true, decision: 'accepted' }],
    })
    const row = await screen.findByRole('row', { name: /NILA S/ })
    expect(within(row).getByText('Accepted on Human check')).toBeVisible()
    expect(within(row).queryByRole('button', { name: 'Re-evaluate' })).toBeNull()
    expect(within(row).queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(within(row).getByRole('checkbox')).toBeDisabled()
  })

  it('narrows to one coordinator, or to the students with none', async () => {
    render(anOverview())
    const list = vi.spyOn(api.evaluation, 'listEntryScores')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Coordinator' }))
    await user.click(await screen.findByRole('option', { name: 'No coordinator' }))
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ coordinator: '' })),
    )
  })

  it('shows what has been spent and what the rest should cost', async () => {
    render(
      anOverview({
        stand_in: false,
        spent_usd: '2',
        to_mark: { entries: 80, sheets: 94, cost_usd: '0.5' },
      }),
    )
    const spend = await screen.findByRole('group', { name: 'What the AI costs' })
    expect(spend).toHaveTextContent('Spent so far₹176')
    expect(spend).toHaveTextContent('Estimated to finish₹44.00')
    expect(spend).toHaveTextContent('80 submissions · 94 pages left to mark')
  })

  it('shows no estimate once nothing is left to mark', async () => {
    render(anOverview({ spent_usd: '2', to_mark: { entries: 0, sheets: 0, cost_usd: '0' } }))
    const spend = await screen.findByRole('group', { name: 'What the AI costs' })
    expect(spend).not.toHaveTextContent('Estimated to finish')
  })

  it('shows the mark for each criterion of a marked student', async () => {
    vi.spyOn(api.evaluation, 'getReview').mockResolvedValue({ data: REVIEW, meta: META })
    render(anOverview(), { rows: [MARKED] })
    const user = userEvent.setup()
    const row = (await screen.findByText('NILA S')).closest('tr')!
    await user.click(within(row).getByRole('button', { name: 'View ›' }))

    const panel = await screen.findByRole('dialog', { name: 'NILA S' })
    expect(await within(panel).findByText('Neat tracing; gaps in the sky.')).toBeVisible()
    expect(within(panel).getByText(/Confidence 90%/)).toHaveTextContent(
      'Confidence 90% · Classes I-III, version 1',
    )
    expect(within(panel).getByText('1st in Class I')).toBeVisible()
    const colour = within(panel).getByText('Colouring without leaving gaps').closest('tr')!
    expect(colour).toHaveTextContent('Large gaps in the sky.')
    expect(colour).toHaveTextContent('1.5 / 5')
  })

  it('opens a student straight from global search', async () => {
    vi.spyOn(api.evaluation, 'getReview').mockResolvedValue({ data: REVIEW, meta: META })
    render(anOverview(), {
      rows: [ROW, MARKED],
      route: '/evaluations/e-1/evaluate?q=ADW1002&entry=en-2',
    })
    const panel = await screen.findByRole('dialog', { name: 'NILA S' })
    expect(await within(panel).findByText('Neat tracing; gaps in the sky.')).toBeVisible()
    expect(vi.spyOn(api.evaluation, 'listEntryScores')).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'ADW1002' }),
    )
    expect(screen.getByRole('searchbox')).toHaveValue('ADW1002')
  })

  it('is read-only for a viewer', async () => {
    render(anOverview(), { roles: ['viewer'] })
    const row = (await screen.findByText('DHANISH A')).closest('tr')!
    expect(within(row).getByRole('button', { name: 'View ›' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Evaluate 80 pending/ })).toBeNull()
    expect(within(row).queryByRole('button', { name: 'Evaluate' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})
