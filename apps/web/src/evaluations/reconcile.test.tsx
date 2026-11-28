import type {
  EvaluationOut,
  MasterReportOut,
  ReconcileOut,
  StudentRowOut,
} from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { toast } from '@extraschool/ui'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationReconcile } from '../screens/EvaluationReconcile'
import { EvaluationStudents } from '../screens/EvaluationStudents'
import { aUser, renderApp, signedInAs } from '../test-utils'

const META = { request_id: null }

const CONTEST: EvaluationOut = {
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
}

const SUMMARY: ReconcileOut = {
  students: 3,
  received: 2,
  missing: 1,
  duplicates: 1,
  unknown: 2,
  no_code: 0,
  by_school: [
    { state: 'TAMIL NADU', school: 'ACHYUTA PUBLIC SCHOOL', students: 2, received: 2, missing: 0 },
    { state: 'TAMIL NADU', school: 'KENDRIYA VIDYALAYA', students: 1, received: 0, missing: 1 },
  ],
  by_coordinator: [
    {
      coordinator: 'ARUNA DEVI',
      coordinator_mobile: '9876543210',
      schools: 1,
      students: 2,
      received: 2,
      missing: 0,
    },
    {
      coordinator: 'MANOJ K',
      coordinator_mobile: '9123456780',
      schools: 1,
      students: 1,
      received: 0,
      missing: 1,
    },
  ],
}

function aStudent(overrides: Partial<StudentRowOut> = {}): StudentRowOut {
  return {
    id: 's-1',
    reg_no: 'ADW1001',
    name: 'DHANISH A',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
    coordinator: 'ARUNA DEVI',
    coordinator_mobile: '9876543210',
    entries: 1,
    ...overrides,
  }
}

const STUDENTS = [
  aStudent(),
  aStudent({ id: 's-2', reg_no: 'ADW1002', name: 'NILA S', entries: 2 }),
  aStudent({
    id: 's-3',
    reg_no: 'ADW1003',
    name: 'RIYA K',
    school: 'KENDRIYA VIDYALAYA',
    coordinator: 'MANOJ K',
    entries: 0,
  }),
]

function render(route: string, { roles = ['organiser'], summary = SUMMARY } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'reconcileSummary').mockResolvedValue({ data: summary, meta: META })
  const listStudents = vi.spyOn(api.evaluation, 'listStudents').mockResolvedValue({
    data: STUDENTS,
    meta: { request_id: null, total: STUDENTS.length, has_more: false, next_cursor: null },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/reconcile" element={<EvaluationReconcile />} />
        <Route path="/evaluations/:evaluationId/students" element={<EvaluationStudents />} />
      </Route>
    </Routes>,
    { route },
  )
  return { listStudents }
}

describe('reconcile (PT-016)', () => {
  it('shows the four figures, and missing opens the students it counts', async () => {
    render('/evaluations/e-1/reconcile')

    const missing = await screen.findByRole('link', { name: /Missing\s*1/ })
    expect(missing).toHaveAttribute('href', '/evaluations/e-1/students?status=missing')
    expect(screen.getByText('67%')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Need a person\s*3/ })).toHaveAttribute(
      'href',
      '/evaluations/e-1/entries',
    )
  })

  it('points each kind of problem at its segment on the entries screen', async () => {
    render('/evaluations/e-1/reconcile')

    expect(
      await screen.findByRole('link', { name: /1 student has more than one submission/ }),
    ).toHaveAttribute('href', '/evaluations/e-1/entries?kind=duplicate')
    expect(screen.getByRole('link', { name: /2 pages have a label/ })).toHaveAttribute(
      'href',
      '/evaluations/e-1/entries?kind=unknown',
    )
    expect(screen.queryByText(/no\s+label/)).toBeNull()
  })

  it('lists schools under their state, with a link to each one’s missing', async () => {
    render('/evaluations/e-1/reconcile')

    const row = (await screen.findByText('KENDRIYA VIDYALAYA')).closest('tr') as HTMLElement
    expect(within(row).getByRole('link', { name: '1 missing' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/students?status=missing&state=TAMIL+NADU&school=KENDRIYA+VIDYALAYA',
    )
    const done = screen.getByText('ACHYUTA PUBLIC SCHOOL').closest('tr') as HTMLElement
    expect(within(done).getByText('All in')).toBeInTheDocument()
  })

  it('by coordinator: their number to call and their missing list to send', async () => {
    render('/evaluations/e-1/reconcile')
    await userEvent.setup().click(await screen.findByRole('tab', { name: /By coordinator/ }))

    const row = screen.getByText('MANOJ K').closest('tr') as HTMLElement
    expect(within(row).getByRole('link', { name: '9123456780' })).toHaveAttribute(
      'href',
      'tel:9123456780',
    )
    expect(within(row).getByRole('link', { name: 'Download list' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/students.csv?coordinator=MANOJ+K&status=missing',
    )
  })

  it('says what to do first when there is no master yet', async () => {
    render('/evaluations/e-1/reconcile', {
      summary: {
        ...SUMMARY,
        students: 0,
        received: 0,
        missing: 0,
        by_school: [],
        by_coordinator: [],
      },
    })
    expect(await screen.findByText(/Upload the student master/)).toBeInTheDocument()
  })
})

describe('students (PT-007)', () => {
  it('shows each student with whether their sheet has arrived', async () => {
    render('/evaluations/e-1/students')

    const missing = (await screen.findByText('RIYA K')).closest('tr') as HTMLElement
    expect(within(missing).getByText('Missing')).toBeInTheDocument()
    const twice = screen.getByText('NILA S').closest('tr') as HTMLElement
    expect(within(twice).getByRole('link', { name: '2 — duplicate' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/entries?q=ADW1002',
    )
  })

  it('filters by status from the tabs, and the CSV follows the filters', async () => {
    const { listStudents } = render('/evaluations/e-1/students')

    await userEvent.setup().click(await screen.findByRole('tab', { name: /Missing/ }))
    await waitFor(() =>
      expect(listStudents).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'missing', page: 1, pageSize: 50 }),
      ),
    )
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/students.csv?status=missing',
    )
  })

  it('reads its filters from the address, as reconcile links to it', async () => {
    const { listStudents } = render('/evaluations/e-1/students?status=missing&coordinator=MANOJ+K')

    await waitFor(() =>
      expect(listStudents).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'missing', coordinator: 'MANOJ K' }),
      ),
    )
    expect(await screen.findByRole('tab', { name: /Missing/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('says when a master upload will match sheets that were waiting', async () => {
    vi.spyOn(api.evaluation, 'uploadMaster').mockResolvedValue({
      data: {
        dry_run: true,
        sheet: 'HW',
        sheets: ['HW'],
        added: 1,
        updated: 0,
        unchanged: 2,
        rejected: 0,
        warnings: 0,
        not_in_file: 0,
        folders_added: 0,
        rematched: 2,
        rows: [],
        rows_truncated: false,
      } satisfies MasterReportOut,
      meta: META,
    })
    render('/evaluations/e-1/students')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Upload student master' }))
    await user.upload(
      await screen.findByLabelText('Student master file'),
      new File(['x'], 'master.xlsx'),
    )
    expect(await screen.findByText(/2 scanned sheets were waiting/)).toBeInTheDocument()
  })

  it('offers no master upload to a viewer', async () => {
    render('/evaluations/e-1/students', { roles: ['viewer'] })
    await screen.findByText('RIYA K')
    expect(screen.queryByRole('button', { name: 'Upload student master' })).toBeNull()
  })
})

describe('uploading one student’s sheets', () => {
  function aFile(name = 'late.pdf', type = 'application/pdf') {
    return new File(['%PDF-1.7'], name, { type })
  }

  it('saves a sheet whose label matches, from the student’s row', async () => {
    const upload = vi.spyOn(api.evaluation, 'uploadStudentSheets').mockResolvedValue({
      data: {
        saved: true,
        warning: null,
        pages: [{ number: 1, seen: 'this_student', reg_no: 'ADW1003', other_name: null }],
        entry_id: 'en-9',
        duplicate: false,
      },
      meta: META,
    })
    const said = vi.spyOn(toast, 'success')
    render('/evaluations/e-1/students')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Upload a sheet for RIYA K' }))
    const panel = await screen.findByRole('dialog', { name: 'Upload for RIYA K' })
    await user.upload(within(panel).getByLabelText('Sheet to upload'), aFile())

    await waitFor(() =>
      expect(upload).toHaveBeenCalledWith(
        expect.objectContaining({ evaluationId: 'e-1', studentId: 's-3', override: false }),
      ),
    )
    await waitFor(() => expect(said).toHaveBeenCalledWith('1 page saved for RIYA K.'))
  })

  it('warns when the label is someone else’s, and can assign it anyway', async () => {
    const upload = vi
      .spyOn(api.evaluation, 'uploadStudentSheets')
      .mockResolvedValueOnce({
        data: {
          saved: false,
          warning: 'The label on page 1 is ADW1001 DHANISH A, not ADW1003 RIYA K.',
          pages: [{ number: 1, seen: 'other_student', reg_no: 'ADW1001', other_name: 'DHANISH A' }],
          entry_id: null,
          duplicate: false,
        },
        meta: META,
      })
      .mockResolvedValueOnce({
        data: {
          saved: true,
          warning: null,
          pages: [{ number: 1, seen: 'other_student', reg_no: 'ADW1001', other_name: 'DHANISH A' }],
          entry_id: 'en-9',
          duplicate: false,
        },
        meta: META,
      })
    const said = vi.spyOn(toast, 'success')
    render('/evaluations/e-1/students')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Upload a sheet for RIYA K' }))
    const panel = await screen.findByRole('dialog', { name: 'Upload for RIYA K' })
    await user.upload(within(panel).getByLabelText('Sheet to upload'), aFile())

    const warning = await within(panel).findByRole('alert')
    expect(warning).toHaveTextContent('The label does not match.')
    expect(warning).toHaveTextContent('ADW1001 DHANISH A, not ADW1003 RIYA K')
    expect(within(panel).getByText('Someone else’s label')).toBeVisible()

    await user.click(within(panel).getByRole('button', { name: 'Assign to RIYA K anyway' }))
    await waitFor(() =>
      expect(upload).toHaveBeenLastCalledWith(
        expect.objectContaining({ studentId: 's-3', override: true }),
      ),
    )
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith('1 page saved for RIYA K, assigned by hand.'),
    )
  })

  it('says a second upload is kept for reconcile', async () => {
    render('/evaluations/e-1/students')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Upload a sheet for DHANISH A' }))
    expect(
      await screen.findByText(/DHANISH A already has a sheet\. This one is kept as well/),
    ).toBeVisible()
  })

  it('offers no upload to a viewer', async () => {
    render('/evaluations/e-1/students', { roles: ['viewer'] })
    expect(await screen.findByText('RIYA K')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Upload a sheet for/ })).toBeNull()
  })
})
