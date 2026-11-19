import type { LabelSummaryOut, PrintRunOut, Role } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationLabels } from '../screens/EvaluationLabels'
import { aUser, renderApp, signedInAs } from '../test-utils'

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
    ...overrides,
  }
}

function render({
  summary = aSummary(),
  runs = [] as PrintRunOut[],
  roles = ['admin'] as Role[],
  route = '/evaluations/e-1/barcodes',
} = {}) {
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
        <Route path="/evaluations/:evaluationId/barcodes" element={<EvaluationLabels />} />
      </Route>
    </Routes>,
    { route },
  )
  return summarySpy
}

function download() {
  return screen.getByRole('link', { name: 'Download PDF' })
}

describe('QR labels', () => {
  it('says how much paper a selection takes', async () => {
    render()
    expect(await screen.findByText(/1,295/)).toBeInTheDocument()
    expect(screen.getByText('54')).toBeInTheDocument()
    expect(download()).toHaveAttribute('href', '/api/evaluations/e-1/labels.pdf?copies=1')
  })

  /** A label run goes out with one bundle: a state, a school, a coordinator. */
  it('prints one school, and the link carries the choice', async () => {
    const summary = render()
    const user = userEvent.setup()
    await screen.findByText(/1,295/)

    await user.selectOptions(
      await screen.findByLabelText('School'),
      'ACHYUTA PUBLIC SCHOOL, DINDIGUL',
    )

    await waitFor(() =>
      expect(summary).toHaveBeenLastCalledWith(
        expect.objectContaining({ school: 'ACHYUTA PUBLIC SCHOOL, DINDIGUL' }),
      ),
    )
    expect(download().getAttribute('href')).toContain('school=ACHYUTA+PUBLIC+SCHOOL%2C+DINDIGUL')
  })

  it('clears the school when the state changes, since a school belongs to one', async () => {
    const summary = render({ route: '/evaluations/e-1/barcodes?state=KARNATAKA&school=X' })
    const user = userEvent.setup()
    await screen.findByText(/1,295/)

    await user.selectOptions(await screen.findByLabelText('State'), 'TAMIL NADU')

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
    const school = await screen.findByLabelText('School')
    expect(
      within(school).getByRole('option', { name: /KENDRIYA VIDYALAYA, HEBBAL \(KARNATAKA\)/ }),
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
