import type {
  DashboardOut,
  EvaluationOut,
  FolderNode,
  MasterReportOut,
  Role,
} from '@extraschool/api-client'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationOverview } from '../screens/EvaluationOverview'
import { anApiError, aUser, renderApp, signedInAs } from '../test-utils'

function aContest(overrides: Partial<EvaluationOut> = {}): EvaluationOut {
  return {
    id: 'e-1',
    name: 'Drawing 2026',
    year: 2026,
    module: 'drawing',
    theme: 'My Village',
    description: null,
    status: 'open',
    finalised_at: null,
    archived_at: null,
    created_at: '2026-10-01T06:30:00Z',
    pinned: false,
    ...overrides,
  }
}

function folder(
  id: string,
  name: string,
  kind: FolderNode['kind'],
  students: number,
  children: FolderNode[] = [],
): FolderNode {
  return { id, parent_id: null, name, kind, depth: 0, students, children }
}

// Shaped like the client's master: State > School > Class > Section.
const TAMIL_NADU = folder('f-1', 'TAMIL NADU', 'state', 29, [
  folder('f-2', 'ACHYUTA PUBLIC SCHOOL, DINDIGUL', 'school', 29, [
    folder('f-3', 'LKG', 'class', 23, [
      folder('f-4', 'A1', 'section', 7),
      folder('f-5', 'A2', 'section', 4),
      folder('f-6', 'A3', 'section', 12),
    ]),
    folder('f-7', 'UKG', 'class', 6, [folder('f-8', 'A1', 'section', 6)]),
  ]),
])

function aDashboard(overrides: Partial<DashboardOut> = {}): DashboardOut {
  return {
    students: 0,
    received: 0,
    marked: 0,
    checked: 0,
    by_class: [],
    attention: {
      missing: 0,
      duplicates: 0,
      unknown: 0,
      no_code: 0,
      no_paper: 0,
      stale: 0,
      to_check: 0,
      flagged: 0,
    },
    rule: { top_n: 10, top_scope: 'class', include_flagged: true, sample_pct: 5 },
    in_check: 0,
    recent: null,
    ...overrides,
  }
}

function renderOverview({
  contest = aContest(),
  tree = [] as FolderNode[],
  roles = ['admin'],
  dashboard = aDashboard(),
}: {
  contest?: EvaluationOut
  tree?: FolderNode[]
  roles?: Role[]
  dashboard?: DashboardOut
} = {}) {
  signedInAs(aUser({ roles }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({
    data: contest,
    meta: { request_id: null },
  })
  vi.spyOn(api.evaluation, 'getTree').mockResolvedValue({ data: tree, meta: { request_id: null } })
  vi.spyOn(api.evaluation, 'contestOverview').mockResolvedValue({
    data: dashboard,
    meta: { request_id: null },
  })
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId" element={<EvaluationOverview />} />
        <Route path="/evaluations" element={<p>the list</p>} />
      </Route>
    </Routes>,
    { route: '/evaluations/e-1' },
  )
}

/**
 * Opening a contest from the list used to land on "Not found", which reads
 * as a broken link rather than an unbuilt screen. This is the page it now
 * lands on.
 */
describe('one contest', () => {
  it('says what it is', async () => {
    renderOverview()

    expect(await screen.findByRole('heading', { name: 'Drawing 2026' })).toBeInTheDocument()
    expect(screen.getByText(/Drawing · 2026 · My Village/)).toBeInTheDocument()
    expect(screen.getByText('Open')).toBeInTheDocument()
  })

  /**
   * A real master is over a thousand students. Every school starts closed,
   * so the page is a row per school rather than a row per section.
   */
  it('lists schools under the first state, closed until opened', async () => {
    renderOverview({ tree: [TAMIL_NADU] })

    const school = await screen.findByRole('button', { name: /ACHYUTA PUBLIC SCHOOL/ })
    expect(school).toHaveAttribute('aria-expanded', 'false')
    expect(within(school).getByText('2 classes')).toBeInTheDocument()
    expect(screen.queryByText('LKG')).toBeNull()

    await userEvent.setup().click(school)
    const classes = screen.getByRole('list', { name: /Classes at ACHYUTA/ })
    const lkg = within(classes).getByText('LKG').closest('li') as HTMLElement
    expect(within(lkg).getByText('23')).toBeInTheDocument()
    expect(lkg).toHaveAttribute('title', 'Sections: A1 7 · A2 4 · A3 12')
  })

  it('finds a school by any part of its name once there are many', async () => {
    const schools = Array.from({ length: 8 }, (_, i) =>
      folder(`s-${i}`, i === 3 ? 'KENDRIYA VIDYALAYA, HEBBAL' : `SCHOOL ${i}, TOWN`, 'school', 10),
    )
    renderOverview({ tree: [folder('k', 'KARNATAKA', 'state', 80, schools)] })

    await userEvent.setup().type(await screen.findByLabelText('Find a school'), 'hebbal')
    const rows = screen.getAllByRole('button', { expanded: false })
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('KENDRIYA')])
  })

  it('opens on the four figures that exist before any sheet is scanned', async () => {
    renderOverview({ tree: [TAMIL_NADU] })

    const figures = await screen.findByRole('group', { name: 'Students in this contest' })
    expect(figures).toHaveTextContent('Students29')
    expect(figures).toHaveTextContent('State1')
    expect(figures).toHaveTextContent('School1')
    expect(figures).toHaveTextContent('Classes2')
  })

  /** An empty card would read as a fault. This says where students come from. */
  it('explains an empty contest and offers the upload', async () => {
    renderOverview()
    expect(await screen.findByText(/No students yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload student master' })).toBeInTheDocument()
  })

  /**
   * 403 and 404 are different facts to the API and the same fact to the
   * reader. Saying "forbidden" would confirm that a guessed id exists.
   */
  it.each(['not_found', 'forbidden'])('does not distinguish %s', async (code) => {
    signedInAs()
    vi.spyOn(api.evaluation, 'getEvaluation').mockRejectedValue(anApiError(code, 404))
    vi.spyOn(api.evaluation, 'getTree').mockResolvedValue({ data: [], meta: { request_id: null } })
    renderApp(
      <Routes>
        <Route element={<RequireAuth />}>
          <Route path="/evaluations/:evaluationId" element={<EvaluationOverview />} />
        </Route>
      </Routes>,
      { route: '/evaluations/e-1' },
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /does not exist, or you have not been given access/i,
    )
  })
})

describe('ending a contest', () => {
  it('finalises only after a confirmation', async () => {
    const finalise = vi.spyOn(api.evaluation, 'finalise').mockResolvedValue({
      data: aContest({ status: 'finalised' }),
      meta: { request_id: null },
    })
    renderOverview()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Finalise' }))
    expect(finalise).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Finalise' }))
    expect(finalise).toHaveBeenCalledWith({ evaluationId: 'e-1' })
  })

  it('offers Reopen, not Finalise, once it is finalised', async () => {
    renderOverview({ contest: aContest({ status: 'finalised' }) })

    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Finalise' })).toBeNull()
  })

  /** Archiving is reversible, and the page is where that is visible. */
  it('offers only Reopen for an archived contest', async () => {
    renderOverview({ contest: aContest({ status: 'archived' }) })

    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull()
  })

  /**
   * An evaluator marks; ending a contest is an organiser's decision. The
   * API refuses them regardless -- this only keeps the buttons that would
   * always fail off the screen.
   */
  it('shows no lifecycle buttons to somebody who may not use them', async () => {
    renderOverview({ roles: ['evaluator'] })

    await screen.findByRole('heading', { name: 'Drawing 2026' })
    for (const name of ['Finalise', 'Archive', 'Reopen']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })
})

function aReport(overrides: Partial<MasterReportOut> = {}): MasterReportOut {
  return {
    dry_run: true,
    sheet: 'HW',
    sheets: ['HW', 'DD'],
    added: 3,
    updated: 0,
    unchanged: 0,
    rejected: 1,
    warnings: 0,
    not_in_file: 0,
    folders_added: 5,
    rematched: 0,
    rows: [
      {
        row: 4,
        reg_no: '',
        name: 'NO NUMBER',
        action: 'rejected',
        reason: 'No REG NO in this row.',
      },
    ],
    rows_truncated: false,
    ...overrides,
  }
}

const MASTER = new File(['PK'], 'master.xlsx', {
  type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
})

describe('the student master', () => {
  /**
   * The preview is the point: a master is one workbook with a sheet per
   * module, and the wrong sheet is a valid file full of the wrong children.
   */
  it('previews, offers the other sheets, then applies the one shown', async () => {
    const upload = vi
      .spyOn(api.evaluation, 'uploadMaster')
      .mockResolvedValueOnce({ data: aReport(), meta: { request_id: null } })
      .mockResolvedValueOnce({
        data: aReport({ sheet: 'DD', added: 7, rejected: 0, rows: [] }),
        meta: { request_id: null },
      })
      .mockResolvedValueOnce({
        data: aReport({ dry_run: false, sheet: 'DD', added: 7, rejected: 0, rows: [] }),
        meta: { request_id: null },
      })
    renderOverview()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Upload student master' }))
    await user.upload(screen.getByLabelText('Student master file'), MASTER)

    expect(await screen.findByText('No REG NO in this row.')).toBeInTheDocument()
    expect(upload).toHaveBeenLastCalledWith(
      expect.objectContaining({ evaluationId: 'e-1', dryRun: true }),
    )

    await user.selectOptions(screen.getByLabelText('Sheet'), 'DD')
    await user.click(await screen.findByRole('button', { name: 'Apply 7 students' }))

    expect(upload).toHaveBeenLastCalledWith(
      expect.objectContaining({ evaluationId: 'e-1', sheet: 'DD', dryRun: false }),
    )
  })

  it('is not offered on a contest that is no longer open', async () => {
    renderOverview({ contest: aContest({ status: 'finalised' }) })
    await screen.findByRole('heading', { name: 'Drawing 2026' })
    expect(screen.queryByRole('button', { name: 'Upload student master' })).toBeNull()
  })

  it('is not offered to a viewer', async () => {
    renderOverview({ roles: ['viewer'] })
    await screen.findByRole('heading', { name: 'Drawing 2026' })
    expect(screen.queryByRole('button', { name: 'Upload student master' })).toBeNull()
  })
})

describe('students by school', () => {
  const KERALA = folder('k-1', 'KERALA', 'state', 10, [
    folder('k-2', 'GOVT SCHOOL, KOCHI', 'school', 10, [folder('k-3', 'Class 1', 'class', 10)]),
  ])

  it('shows each state’s share, opens the first, and totals the rest', async () => {
    renderOverview({ tree: [TAMIL_NADU, KERALA] })

    const tamil = await screen.findByRole('button', { name: /Tamil Nadu/ })
    expect(tamil).toHaveAttribute('aria-expanded', 'true')
    expect(tamil).toHaveTextContent('74%')
    const kerala = screen.getByRole('button', { name: /Kerala/ })
    expect(kerala).toHaveAttribute('aria-expanded', 'false')
    expect(kerala).toHaveTextContent('26%')
    expect(screen.queryByRole('button', { name: /GOVT SCHOOL/ })).toBeNull()
    const totalRow = screen.getByText('All states', { selector: 'span' }).parentElement
    expect(totalRow).toHaveTextContent('All states239100%')

    await userEvent.setup().click(kerala)
    expect(screen.getByRole('button', { name: /GOVT SCHOOL/ })).toBeVisible()
  })

  it('narrows to one state, and says how many more schools a long state has', async () => {
    const schools = Array.from({ length: 8 }, (_, i) =>
      folder(`s-${i}`, `SCHOOL ${i}, TOWN`, 'school', 10),
    )
    renderOverview({ tree: [folder('ka', 'KARNATAKA', 'state', 80, schools), KERALA] })
    const user = userEvent.setup()

    const more = await screen.findByRole('button', { name: '+ 3 more schools' })
    await user.click(more)
    expect(screen.getByRole('button', { name: /SCHOOL 7, TOWN/ })).toBeVisible()

    await user.selectOptions(screen.getByLabelText('State'), 'k-1')
    expect(screen.queryByRole('button', { name: /Karnataka/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Kerala/ })).toBeVisible()
  })
})

describe('overview progress (PT-037)', () => {
  const BUSY = aDashboard({
    students: 30,
    received: 5,
    marked: 2,
    checked: 1,
    by_class: [
      { label: 'LKG', students: 23, received: 4, marked: 1, checked: 0 },
      { label: 'Class V', students: 7, received: 1, marked: 1, checked: 1 },
    ],
    attention: {
      missing: 25,
      duplicates: 2,
      unknown: 0,
      no_code: 1,
      no_paper: 0,
      stale: 0,
      to_check: 1,
      flagged: 0,
    },
    in_check: 2,
    recent: [
      {
        id: 7,
        at: '2026-11-28T10:30:00Z',
        actor_name: 'Asha Organiser',
        action: 'mark.changed',
        what: 'Mark changed',
        target: 'NILA S (ADW1002)',
        detail: {},
      },
    ],
  })

  it('lists only what needs attention, each with the way to fix it', async () => {
    renderOverview({ tree: [TAMIL_NADU], dashboard: BUSY })
    const section = await screen.findByRole('region', { name: /Needs attention/ })
    const cards = within(section).getAllByRole('listitem')
    expect(cards).toHaveLength(4)
    expect(within(section).getByText('students have no sheet').closest('li')).toHaveTextContent(
      '25',
    )
    expect(within(section).getByRole('link', { name: 'See who →' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/students?status=missing',
    )
    expect(within(section).getByRole('link', { name: 'Resolve →' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/entries?kind=duplicate',
    )
    expect(within(section).queryByText(/unknown label/)).toBeNull()
  })

  it('shows progress overall and by class, the check rule and recent activity', async () => {
    renderOverview({ tree: [TAMIL_NADU], dashboard: BUSY })
    const figures = await screen.findByRole('group', { name: 'Progress of the contest' })
    expect(figures).toHaveTextContent('Sheets received5 · 17% of students')
    expect(figures).toHaveTextContent('Checked by a person1 · 50% of marked')
    expect(screen.getByRole('meter', { name: 'LKG received' })).toHaveAttribute(
      'aria-valuenow',
      '4',
    )
    expect(screen.getByText(/A person checks the top 10 per class/)).toBeVisible()
    expect(screen.getByText(/NILA S \(ADW1002\)/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'See all in Audit' })).toBeVisible()
  })

  it('says when nothing needs attention, and hides activity from non-admins', async () => {
    renderOverview({
      tree: [TAMIL_NADU],
      roles: ['organiser'],
      dashboard: aDashboard({ students: 30, received: 30, recent: null }),
    })
    expect(await screen.findByText(/Nothing needs attention/)).toBeVisible()
    expect(screen.queryByText('Recent activity')).toBeNull()
  })
})
