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
import { aUser, choose, renderApp, signedInAs } from '../test-utils'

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
  by_class: [],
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

function render(
  route: string,
  { roles = ['organiser'], summary = SUMMARY, students = STUDENTS } = {},
) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'reconcileSummary').mockResolvedValue({ data: summary, meta: META })
  const listStudents = vi.spyOn(api.evaluation, 'listStudents').mockResolvedValue({
    data: students,
    meta: { request_id: null, total: students.length, has_more: false, next_cursor: null },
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

  it('pages through the schools, eight at a time, and narrows to one state', async () => {
    const schools = Array.from({ length: 10 }, (_, i) => ({
      state: i < 7 ? 'KARNATAKA' : 'TAMIL NADU',
      school: `SCHOOL ${String(i + 1).padStart(2, '0')}`,
      students: 5,
      received: 0,
      missing: 5,
    }))
    render('/evaluations/e-1/reconcile', { summary: { ...SUMMARY, by_school: schools } })
    const user = userEvent.setup()

    expect(await screen.findByText('Showing 1 to 8 of 10 schools')).toBeInTheDocument()
    expect(screen.getByText('SCHOOL 08')).toBeInTheDocument()
    expect(screen.queryByText('SCHOOL 09')).toBeNull()
    // A state's line counts all its schools, wherever the page breaks.
    const tamil = screen.getByText('TAMIL NADU', { selector: 'th' }).closest('tr') as HTMLElement
    expect(within(tamil).getByRole('link', { name: '15 missing' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('SCHOOL 09')).toBeInTheDocument()
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument()

    await choose(user, 'State', 'KARNATAKA')
    expect(screen.getByText('Showing 1 to 7 of 7 schools')).toBeInTheDocument()
    expect(screen.queryByText('SCHOOL 09')).toBeNull()
  })
})

describe('students (PT-007)', () => {
  it('shows each student with whether their sheet has arrived', async () => {
    render('/evaluations/e-1/students')

    const missing = (await screen.findByText('RIYA K')).closest('tr') as HTMLElement
    expect(within(missing).getByText('Not received')).toBeInTheDocument()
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

  it('narrows to one class, and the CSV carries it', async () => {
    const { listStudents } = render('/evaluations/e-1/students', {
      summary: {
        ...SUMMARY,
        by_class: [
          { key: 7, name: 'Class VII', students: 2, received: 2 },
          { key: 10, name: 'Class X', students: 1, received: 0 },
        ],
      },
    })
    const user = userEvent.setup()
    // The filter comes before the column header of the same name.
    await user.click((await screen.findAllByRole('button', { name: 'Class' }))[0]!)
    await user.click(await screen.findByRole('option', { name: 'Class X' }))
    await waitFor(() =>
      expect(listStudents).toHaveBeenLastCalledWith(expect.objectContaining({ _class: 10 })),
    )
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/evaluations/e-1/students.csv?class=10',
    )
  })

  it('sorts by a column header, and back the other way', async () => {
    const { listStudents } = render('/evaluations/e-1/students')
    const user = userEvent.setup()
    const table = await screen.findByRole('table')
    await user.click(within(table).getByRole('button', { name: 'School' }))
    await waitFor(() =>
      expect(listStudents).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'school', dir: 'asc' }),
      ),
    )
    await user.click(within(table).getByRole('button', { name: 'School' }))
    await waitFor(() =>
      expect(listStudents).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'school', dir: 'desc' }),
      ),
    )
    expect(within(table).getByRole('columnheader', { name: 'School' })).toHaveAttribute(
      'aria-sort',
      'descending',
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

describe('removing students', () => {
  const WITHOUT_SHEETS = [
    ...STUDENTS,
    aStudent({ id: 's-4', reg_no: 'ADW1004', name: 'KAVIN R', entries: 0 }),
  ]

  it('removes the ticked students, after asking', async () => {
    const remove = vi
      .spyOn(api.evaluation, 'removeStudents')
      .mockResolvedValue({ data: { removed: 2 }, meta: META })
    render('/evaluations/e-1/students', { students: WITHOUT_SHEETS })
    const user = userEvent.setup()

    await user.click(await screen.findByLabelText('Select RIYA K'))
    await user.click(screen.getByLabelText('Select KAVIN R'))
    expect(screen.getByText('2 students selected')).toBeInTheDocument()
    expect(screen.getByText('RIYA K').closest('tr')).toHaveAttribute('data-selected', 'true')

    await user.click(screen.getByRole('button', { name: 'Remove 2 students' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Remove 2 students?')
    expect(dialog).toHaveTextContent(/cannot be removed until that sheet is removed/)
    await user.click(within(dialog).getByRole('button', { name: 'Remove 2 students' }))

    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { ids: ['s-3', 's-4'] },
      }),
    )
    await waitFor(() => expect(screen.queryByText('2 students selected')).toBeNull())
  })

  it('removes one from its row, by name', async () => {
    const remove = vi
      .spyOn(api.evaluation, 'removeStudents')
      .mockResolvedValue({ data: { removed: 1 }, meta: META })
    render('/evaluations/e-1/students')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Remove RIYA K' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Remove RIYA K?')
    await user.click(within(dialog).getByRole('button', { name: 'Remove student' }))
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({ evaluationId: 'e-1', requestBody: { ids: ['s-3'] } }),
    )
  })

  /** Their drawing would go with them, so the sheet is removed first, from Entries. */
  it('cannot tick or remove a student whose sheet has arrived', async () => {
    render('/evaluations/e-1/students')
    expect(await screen.findByLabelText('Select DHANISH A')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove NILA S' })).toBeDisabled()
    // Select-all takes only the one without a sheet.
    await userEvent.setup().click(screen.getByLabelText(/Select every student on this page/))
    expect(screen.getByText('1 student selected')).toBeInTheDocument()
  })

  it('says why when the API refuses', async () => {
    vi.spyOn(api.evaluation, 'removeStudents').mockRejectedValue(
      new Error('Two of them have sheets.'),
    )
    const said = vi.spyOn(toast, 'error')
    render('/evaluations/e-1/students')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Remove RIYA K' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Remove student',
      }),
    )
    await waitFor(() => expect(said).toHaveBeenCalled())
  })

  it('offers no ticks or removal to a viewer', async () => {
    render('/evaluations/e-1/students', { roles: ['viewer'] })
    await screen.findByText('RIYA K')
    expect(screen.queryByLabelText('Select RIYA K')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove RIYA K' })).toBeNull()
  })

  /** An evaluator uploads sheets and prints labels; taking a child out is not theirs. */
  it('offers an evaluator uploads, but no removal', async () => {
    render('/evaluations/e-1/students', { roles: ['evaluator'] })
    await screen.findByText('RIYA K')
    expect(screen.getByRole('button', { name: 'Upload student master' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Select RIYA K')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove RIYA K' })).toBeNull()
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
