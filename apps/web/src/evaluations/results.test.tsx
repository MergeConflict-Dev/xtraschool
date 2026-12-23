import type { EvaluationOut, ResultRowOut, ResultsOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationResults } from '../screens/EvaluationResults'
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

function aRow(overrides: Partial<ResultRowOut>): ResultRowOut {
  return {
    entry_id: 'en-1',
    rank: 1,
    rank_in: 'Class I',
    student: 'NILA S',
    reg_no: 'ADW1002',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
    marks: { tracing: '2.000', colouring: '1.500' },
    total: '3.500',
    ai_total: '3.500',
    status: 'ai_only',
    ...overrides,
  }
}

const PAPERS = [
  { id: 'p-1', name: 'LKG & UKG', classes: ['LKG', 'UKG'], marked: 0 },
  { id: 'p-2', name: 'Classes I-III', classes: ['Class I', 'Class II', 'Class III'], marked: 3 },
]

function someResults(overrides: Partial<ResultsOut> = {}): ResultsOut {
  return {
    papers: PAPERS,
    paper: PAPERS[1]!,
    version: 1,
    columns: [
      { key: 'tracing', name: 'Proper tracing', max: 2 },
      { key: 'colouring', name: 'Colouring without gaps', max: 2 },
    ],
    out_of: 4,
    rank_by: 'class',
    classes: [],
    rows: [
      aRow({}),
      aRow({
        entry_id: 'en-2',
        rank: 2,
        student: 'DHANISH A',
        reg_no: 'ADW1001',
        total: '4.000',
        ai_total: '3.000',
        status: 'changed',
      }),
      aRow({ entry_id: 'en-3', rank: 4, student: 'ARUN P', status: 'flagged' }),
    ],
    total: 3,
    page_size: 50,
    not_marked: 2,
    flagged: 1,
    changed: 1,
    ...overrides,
  }
}

function render(results: ResultsOut = someResults(), { roles = ['organiser'] } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'entryScoreOptions').mockResolvedValue({
    data: { sections: [], regions: [], schools: [], coordinators: ['RAVI KUMAR', 'MEENA'] },
    meta: META,
  })
  const get = vi
    .spyOn(api.evaluation, 'getResults')
    .mockResolvedValue({ data: results, meta: META })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/results" element={<EvaluationResults />} />
      </Route>
    </Routes>,
    { route: '/evaluations/e-1/results' },
  )
  return get
}

describe('results (PT-027)', () => {
  it('ranks the paper with a column per criterion', async () => {
    render()
    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: /Proper tracing/ })).toHaveTextContent(
      '/2',
    )
    const nila = within(table).getByRole('row', { name: 'NILA S, rank 1 in Class I' })
    expect(nila).toHaveTextContent('3.5')
    expect(within(table).getByRole('row', { name: /DHANISH A/ })).toHaveTextContent('Changed')
    expect(screen.getByText(/2 submissions on this paper are not marked yet/)).toBeVisible()
    expect(screen.getByText(/1 is flagged for the organiser/)).toBeVisible()
  })

  it('switches paper and how ranks are counted', async () => {
    const get = render()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: /LKG & UKG/ }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ paper: 'p-1', rankBy: 'class' }),
      ),
    )
    await user.selectOptions(screen.getByLabelText('Rank within'), 'state')
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ rankBy: 'state' })),
    )
    expect(screen.getByRole('link', { name: 'Export Excel' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/results.xlsx?rank_by=state',
    )
  })

  it('narrows to one class and sorts by any column header', async () => {
    const get = render(
      someResults({
        classes: [
          { key: 1, label: 'Class I' },
          { key: 2, label: 'Class II' },
        ],
      }),
    )
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Class'), '2')
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ _class: 2, page: 1 })),
    )
    const table = screen.getByRole('table')
    // A criterion's marks, highest first, then the other way.
    await user.click(within(table).getByRole('button', { name: /Proper tracing/ }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ _class: 2, sort: 'mark:tracing', dir: 'desc' }),
      ),
    )
    await user.click(within(table).getByRole('button', { name: /Proper tracing/ }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'mark:tracing', dir: 'asc' }),
      ),
    )
    await user.click(within(table).getByRole('button', { name: 'Student' }))
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'student', dir: 'asc' }),
      ),
    )
    expect(within(table).getByRole('columnheader', { name: 'Student' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    )
  })

  it('opens a student, with a way into the human check', async () => {
    vi.spyOn(api.evaluation, 'getEntry').mockReturnValue(new Promise(() => {}) as never)
    vi.spyOn(api.evaluation, 'getReview').mockReturnValue(new Promise(() => {}) as never)
    render()
    await userEvent
      .setup()
      .click(await screen.findByRole('row', { name: 'NILA S, rank 1 in Class I' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/rank 1 in Class I/)).toBeVisible()
    expect(within(dialog).getByRole('link', { name: 'Open in human check' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/human-check?entry=en-1',
    )
  })

  it('does not offer the download to a viewer', async () => {
    render(someResults(), { roles: ['viewer'] })
    expect(await screen.findByRole('table')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Export Excel' })).toBeNull()
    expect(screen.queryByRole('button', { name: /result PDF/ })).toBeNull()
  })

  it('is called the Analytical report', async () => {
    render()
    expect(await screen.findByRole('heading', { name: 'Analytical report' })).toBeVisible()
  })

  it('narrows to one coordinator', async () => {
    const get = render()
    await userEvent.setup().selectOptions(await screen.findByLabelText('Coordinator'), 'MEENA')
    await waitFor(() =>
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ coordinator: 'MEENA' })),
    )
  })

  it("downloads one student's result as a PDF, from the row and from the panel", async () => {
    vi.spyOn(api.evaluation, 'getEntry').mockReturnValue(new Promise(() => {}) as never)
    vi.spyOn(api.evaluation, 'getReview').mockReturnValue(new Promise(() => {}) as never)
    const fetchPdf = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response('%PDF-1.4', {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-disposition': "attachment; filename*=UTF-8''ADW1002%20NILA%20S%20result.pdf",
          },
        }),
      ),
    )
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:result'), revokeObjectURL: vi.fn() })
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render()
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Download the result PDF of NILA S' }),
    )
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1))
    expect(fetchPdf).toHaveBeenLastCalledWith(
      '/api/evaluations/e-1/results/en-1/pdf?rank_by=class',
      {
        credentials: 'same-origin',
      },
    )
    expect((clicked.mock.contexts[0] as HTMLAnchorElement).download).toBe(
      'ADW1002 NILA S result.pdf',
    )
    // The row's button does not open the panel.
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('row', { name: 'NILA S, rank 1 in Class I' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(
      within(dialog).getByRole('button', { name: 'Download the result PDF of NILA S' }),
    )
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(2))
  })

  it('sends you to Setup when there are no papers', async () => {
    render(someResults({ papers: [], paper: null, rows: [], columns: [], total: 0 }))
    expect(await screen.findByText(/No question papers yet/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Setup' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/setup',
    )
  })
})
