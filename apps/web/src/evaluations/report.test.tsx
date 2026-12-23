import type { EvaluationOut, ReportOut, ReportRowOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import { toast } from '@extraschool/ui'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationReport } from '../screens/EvaluationReport'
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

function aRow(overrides: Partial<ReportRowOut>): ReportRowOut {
  return {
    entry_id: 'en-1',
    rank: 1,
    scope_rank: 1,
    student: 'ARUN P',
    reg_no: 'ADW1004',
    class_label: 'II - A',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
    paper: 'Classes I-III',
    total: '4.000',
    out_of: 4,
    pct: '100.00',
    ai_total: '4.000',
    change: '0.000',
    flags: [],
    checked_by: null,
    status: 'ai_only',
    ...overrides,
  }
}

function aReport(overrides: Partial<ReportOut> = {}): ReportOut {
  return {
    kpis: {
      students: 4,
      average_pct: '71.25',
      spread_pct: '18.40',
      highest_pct: '100.00',
      top5_from_pct: '96.25',
      checked_by_person: 1,
    },
    options: {
      states: ['KERALA', 'TAMIL NADU'],
      classes: [
        { key: 1, label: 'Class I' },
        { key: 7, label: 'Class VII' },
      ],
      schools: ['ACHYUTA PUBLIC SCHOOL'],
      flags: ['incomplete'],
      coordinators: ['RAVI KUMAR'],
    },
    rows: [
      aRow({}),
      aRow({
        entry_id: 'en-2',
        rank: 2,
        student: 'NILA S',
        reg_no: 'ADW1002',
        total: '3.500',
        ai_total: '2.000',
        change: '1.500',
        pct: '87.50',
        checked_by: 'Asha Organiser',
        status: 'changed',
      }),
      aRow({
        entry_id: 'en-3',
        rank: 3,
        student: 'RIYA K',
        paper: 'Classes VII-VIII',
        total: '6.000',
        out_of: 10,
        pct: '60.00',
        flags: ['incomplete'],
      }),
    ],
    total: 3,
    page_size: 50,
    tied_groups: 0,
    not_marked: 2,
    showing: '',
    pdf_row_limit: 5000,
    ...overrides,
  }
}

function render(report: ReportOut = aReport(), { roles = ['organiser'], route = '' } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  const get = vi.spyOn(api.evaluation, 'getReport').mockResolvedValue({ data: report, meta: META })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/report" element={<EvaluationReport />} />
      </Route>
    </Routes>,
    { route: `/evaluations/e-1/report${route}` },
  )
  return get
}

describe('merged report (PT-032)', () => {
  it('shows the figures and the leaderboard across papers', async () => {
    render()
    const figures = await screen.findByRole('group', { name: 'The report in figures' })
    expect(figures).toHaveTextContent('Average71.3%')
    expect(figures).toHaveTextContent('Top 5% starts at96.3%')
    expect(figures).toHaveTextContent('Checked by a person125%')
    const table = screen.getByRole('table')
    const nila = within(table).getByRole('row', { name: 'NILA S, rank 2' })
    expect(nila).toHaveTextContent('87.5%')
    expect(nila).toHaveTextContent('+1.5')
    expect(nila).toHaveTextContent('Asha Organiser')
    expect(within(table).getByRole('row', { name: 'RIYA K, rank 3' })).toHaveTextContent('6 / 10')
    expect(screen.getByText(/2 not marked yet/)).toBeVisible()
  })

  it('sorts by a column header, marks highest first, and turns round', async () => {
    const get = render()
    const user = userEvent.setup()
    const table = await screen.findByRole('table')
    await user.click(within(table).getByRole('button', { name: 'Final' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'final', dir: 'desc', page: 1 }),
      ),
    )
    expect(within(table).getByRole('columnheader', { name: 'Final' })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
    await user.click(within(table).getByRole('button', { name: 'Final' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'final', dir: 'asc' })),
    )
    await user.click(within(table).getByRole('button', { name: 'Student' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name', dir: 'asc' })),
    )
  })

  it('filters through the URL, and the export carries the filters', async () => {
    const get = render()
    const user = userEvent.setup()
    // The filter, which comes before the column header of the same name.
    await user.click((await screen.findAllByRole('button', { name: 'Class' }))[0]!)
    await user.click(await screen.findByRole('option', { name: 'Class VII' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ _class: 7 })),
    )
    await user.type(screen.getByLabelText('Top'), '3')
    await user.tab()
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ _class: 7, topN: 3, topScope: 'class' }),
      ),
    )
    expect(screen.getByRole('link', { name: 'Export Excel' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/report.xlsx?class=7&top_n=3&top_scope=class',
    )
    await user.click(screen.getByRole('button', { name: 'Remove Class VII' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ _class: null, topN: 3 })),
    )
  })

  it('filters by coordinator, and the export says so', async () => {
    const get = render(aReport(), { route: '?coordinator=RAVI%20KUMAR' })
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ coordinator: 'RAVI KUMAR' })),
    )
    expect(await screen.findByRole('button', { name: 'Remove RAVI KUMAR' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Export Excel' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/report.xlsx?coordinator=RAVI+KUMAR',
    )
  })

  it('reads its filters from a shared link, and says when a tie ran over', async () => {
    const get = render(aReport({ tied_groups: 2 }), {
      route: '?state=KERALA&top_n=1&top_scope=school',
    })
    expect(
      await screen.findByText(/2 groups have more than 1 because of a tie at the cut-off/),
    ).toBeVisible()
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'KERALA', topN: 1, topScope: 'school' }),
    )
    expect(screen.getByRole('button', { name: 'Remove Top 1 per school' })).toBeVisible()
  })

  it('does not offer the download to a viewer', async () => {
    render(aReport(), { roles: ['viewer'] })
    expect(await screen.findByRole('table')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Export Excel' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Download PDF' })).toBeNull()
  })

  it('downloads the view on screen as a PDF (PT-033)', async () => {
    const fetchPdf = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('%PDF-1.4', {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition':
            "attachment; filename*=UTF-8''Drawing%202026%20merged%20report.pdf",
        },
      }),
    )
    const made = vi.fn(() => 'blob:report')
    Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() })
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(aReport(), { route: '?class=7&top_n=3' })
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Download PDF' }))
    await waitFor(() => expect(clicked).toHaveBeenCalled())
    expect(fetchPdf).toHaveBeenCalledWith(
      '/api/evaluations/e-1/report.pdf?class=7&top_n=3&top_scope=class',
      {
        credentials: 'same-origin',
      },
    )
    const link = clicked.mock.contexts[0] as HTMLAnchorElement
    expect(link.download).toBe('Drawing 2026 merged report.pdf')
    expect(link.href).toBe('blob:report')
  })

  it('says why when the PDF is refused', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ detail: 'A PDF holds up to 5,000 students and this view has 9,000.' }),
        {
          status: 422,
          headers: { 'content-type': 'application/problem+json' },
        },
      ),
    )
    const said = vi.spyOn(toast, 'error')
    render()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Download PDF' }))
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith(
        'A PDF holds up to 5,000 students and this view has 9,000.',
      ),
    )
  })

  it('sends you to Evaluate when nobody is marked', async () => {
    render(aReport({ rows: [], total: 0, kpis: { ...aReport().kpis, students: 0 } }))
    expect(await screen.findByText(/Nobody is marked yet/)).toBeVisible()
  })
})
