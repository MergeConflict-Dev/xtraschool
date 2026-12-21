import type { LabelStudentOut, LabelSummaryOut, PrintRunOut, Role } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationLabels } from '../screens/EvaluationLabels'
import { aUser, choose, renderApp, signedInAs } from '../test-utils'

function aSummary(overrides: Partial<LabelSummaryOut> = {}): LabelSummaryOut {
  return {
    students: 1295,
    labels: 1295,
    pages: 54,
    max_labels: 2400,
    states: [
      { name: 'KARNATAKA', students: 507, state: null },
      { name: 'TAMIL NADU', students: 788, state: null },
    ],
    schools: [
      { name: 'KENDRIYA VIDYALAYA, HEBBAL', students: 98, state: 'KARNATAKA' },
      { name: 'ACHYUTA PUBLIC SCHOOL, DINDIGUL', students: 61, state: 'TAMIL NADU' },
    ],
    coordinators: [{ name: 'ARUNA DEVI', students: 61, state: null }],
    classes: [],
    ...overrides,
  }
}

const QR = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E'

function aCode(overrides: Partial<LabelStudentOut> = {}): LabelStudentOut {
  return {
    id: 's-1',
    reg_no: 'ADW1001',
    name: 'DHANISH A',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL, DINDIGUL',
    state: 'TAMIL NADU',
    coordinator: 'ARUNA DEVI',
    qr: QR,
    ...overrides,
  }
}

function render({
  summary = aSummary(),
  runs = [] as PrintRunOut[],
  roles = ['admin'] as Role[],
  route = '/evaluations/e-1/qr-codes',
  codes = [aCode(), aCode({ id: 's-2', reg_no: 'ADW1002', name: 'NILA S' })],
  total = 2,
} = {}) {
  const listSpy = vi.spyOn(api.evaluation, 'labelStudents').mockResolvedValue({
    data: codes,
    meta: { request_id: null, total, has_more: total > codes.length, next_cursor: null },
  })
  signedInAs(aUser({ roles }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({
    data: {
      id: 'e-1',
      name: 'Handwriting 2026',
      year: 2026,
      module: 'handwriting',
      theme: null,
      description: null,
      status: 'open',
      finalised_at: null,
      archived_at: null,
      created_at: '2026-11-01T00:00:00Z',
      pinned: false,
    },
    meta: { request_id: null },
  })
  const summarySpy = vi
    .spyOn(api.evaluation, 'labelSummary')
    .mockResolvedValue({ data: summary, meta: { request_id: null } })
  vi.spyOn(api.evaluation, 'labelRuns').mockResolvedValue({
    data: runs,
    meta: { request_id: null },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/qr-codes" element={<EvaluationLabels />} />
      </Route>
    </Routes>,
    { route },
  )
  Object.assign(summarySpy, { list: listSpy })
  return summarySpy as typeof summarySpy & { list: typeof listSpy }
}

function download() {
  return screen.getByRole('link', { name: 'Download PDF' })
}

describe('QR labels', () => {
  it('says how much paper a selection takes', async () => {
    render()
    expect(await screen.findByText('54 sheets of A4')).toBeInTheDocument()
    expect(screen.getByText(/1,295 labels for 1,295 students/)).toBeInTheDocument()
    expect(download()).toHaveAttribute('href', '/api/evaluations/e-1/labels.pdf?copies=1')
  })

  /** A label run goes out with one bundle: a state, a school, a coordinator. */
  it('prints one school, and the link carries the choice', async () => {
    const summary = render()
    const user = userEvent.setup()
    await screen.findByText(/1,295/)

    await choose(user, 'School', /^ACHYUTA PUBLIC SCHOOL, DINDIGUL/)

    await waitFor(() =>
      expect(summary).toHaveBeenLastCalledWith(
        expect.objectContaining({ school: 'ACHYUTA PUBLIC SCHOOL, DINDIGUL' }),
      ),
    )
    expect(download().getAttribute('href')).toContain('school=ACHYUTA+PUBLIC+SCHOOL%2C+DINDIGUL')
  })

  it('prints one class, and the link carries it', async () => {
    const summary = render({
      summary: aSummary({
        classes: [
          { key: -2, name: 'LKG', students: 40 },
          { key: 10, name: 'Class X', students: 120 },
        ],
      }),
    })
    const user = userEvent.setup()
    await screen.findByText(/1,295/)
    await choose(user, 'Class', /^Class X/)
    await waitFor(() =>
      expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ _class: 10 })),
    )
    expect(download().getAttribute('href')).toContain('class=10')
  })

  it('clears the school when the state changes, since a school belongs to one', async () => {
    const summary = render({ route: '/evaluations/e-1/qr-codes?state=KARNATAKA&school=X' })
    const user = userEvent.setup()
    await screen.findByText(/1,295/)

    await choose(user, 'State', /^TAMIL NADU/)

    await waitFor(() =>
      expect(summary).toHaveBeenLastCalledWith({
        evaluationId: 'e-1',
        copies: 1,
        state: 'TAMIL NADU',
      }),
    )
  })

  it('names a school with its state while no state is chosen', async () => {
    render()
    await screen.findByText(/1,295/)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'School' }))
    expect(
      screen.getByRole('option', { name: /KENDRIYA VIDYALAYA, HEBBAL \(KARNATAKA\)/ }),
    ).toBeInTheDocument()
  })

  it('outlines labels for a test print on plain paper', async () => {
    render()
    await userEvent.setup().click(await screen.findByLabelText(/Outline each label/))
    expect(download().getAttribute('href')).toContain('guides=true')
  })

  it('refuses a selection too big for one file and says how to split it', async () => {
    render({ summary: aSummary({ students: 5000, labels: 5000, pages: 209 }) })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a state, school or coordinator',
    )
    expect(screen.queryByRole('link', { name: 'Download PDF' })).toBeNull()
  })

  it('does not offer the download to a viewer', async () => {
    render({ roles: ['viewer'] })
    expect(await screen.findByText(/needs the evaluator role/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Download PDF' })).toBeNull()
  })

  it('lists what has been printed, and by whom', async () => {
    render({
      runs: [
        {
          id: 'r-1',
          created_at: '2026-11-19T10:00:00Z',
          printed_by: 'Asha Venkatesh',
          filters: { school: 'ACHYUTA PUBLIC SCHOOL, DINDIGUL' },
          students: 61,
          copies: 2,
          pages: 6,
        },
      ],
    })
    const row = (await screen.findByText('Asha Venkatesh')).closest('tr') as HTMLElement
    expect(row).toHaveTextContent('ACHYUTA PUBLIC SCHOOL, DINDIGUL · 2 each')
    expect(row).toHaveTextContent('61')
  })

  it('sends a contest without students back to upload them', async () => {
    render({
      summary: aSummary({
        students: 0,
        labels: 0,
        pages: 0,
        states: [],
        schools: [],
        coordinators: [],
      }),
    })
    expect(await screen.findByRole('link', { name: 'Upload the student master' })).toHaveAttribute(
      'href',
      '/evaluations/e-1',
    )
  })
})

describe('students and their codes', () => {
  it('lists the selection with each code, and reprints one label', async () => {
    render()
    const nila = (await screen.findByText('NILA S')).closest('tr') as HTMLElement
    expect(within(nila).getByRole('link', { name: "Print NILA S's label" })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/labels.pdf?reg_no=ADW1002',
    )
    const user = userEvent.setup()
    await user.click(within(nila).getByRole('button', { name: "Show NILA S's code" }))
    const panel = await screen.findByRole('dialog', { name: 'NILA S' })
    expect(within(panel).getByRole('img', { name: 'QR code for ADW1002 NILA S' })).toHaveAttribute(
      'src',
      QR,
    )
    expect(within(panel).getByRole('link', { name: 'Print this label' })).toBeVisible()
  })

  it('searches, pages, and follows the selection above', async () => {
    const codes = Array.from({ length: 24 }, (_, i) =>
      aCode({ id: `s-${i}`, reg_no: `ADW${1000 + i}`, name: `CHILD ${i}` }),
    )
    const { list } = render({
      codes,
      total: 60,
      route: '/evaluations/e-1/qr-codes?state=KARNATAKA',
    })
    await screen.findByText('CHILD 0')
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'KARNATAKA', q: '', page: 1, pageSize: 24 }),
    )

    const user = userEvent.setup()
    expect(screen.getByText('1 to 24 of 60 students')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })))

    await user.type(screen.getByPlaceholderText('Search by name, reg no or school'), 'ravi{Enter}')
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'ravi', page: 1 })),
    )
  })

  it('shows codes to a viewer but no print link', async () => {
    render({ roles: ['viewer'] })
    expect(await screen.findByText('NILA S')).toBeVisible()
    expect(screen.queryByRole('link', { name: /Print .* label/ })).toBeNull()
  })
})
