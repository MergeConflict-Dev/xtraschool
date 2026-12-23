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
    spend: {
      spent_usd: '0',
      to_mark: { entries: 0, sheets: 0, cost_usd: '0' },
      inr_per_usd: '88',
      stand_in: false,
    },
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
        <Route path="/evaluations/drawing" element={<p>the drawing list</p>} />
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
    // The theme is no longer asked for, so the line does not show it.
    expect(screen.getByText(/Drawing · 2026 · added/)).toBeInTheDocument()
    expect(screen.queryByText(/My Village/)).toBeNull()
    expect(screen.getByText('Open')).toBeInTheDocument()
  })

  /**
   * A real master is over a thousand students in thirty-odd schools. The
   * page shows the schools as a list and one school's classes beside it,
   * the largest school chosen on arrival.
   */
  it('lists the schools and shows the chosen one’s classes beside them', async () => {
    renderOverview({ tree: [TAMIL_NADU] })

    const schools = await screen.findByRole('list', { name: 'Schools' })
    const school = within(schools).getByRole('button', { name: /ACHYUTA PUBLIC SCHOOL/ })
    expect(school).toHaveAttribute('aria-pressed', 'true')
    expect(within(school).getByText('2 classes')).toBeInTheDocument()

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
    const rows = within(screen.getByRole('list', { name: 'Schools' })).getAllByRole('button')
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
  it('shows what the AI has cost and what the rest should', async () => {
    renderOverview({
      dashboard: aDashboard({
        students: 120,
        spend: {
          spent_usd: '1.5',
          to_mark: { entries: 40, sheets: 40, cost_usd: '0.25' },
          inr_per_usd: '88',
          stand_in: false,
        },
      }),
    })
    const spend = await screen.findByRole('group', { name: 'What the AI costs' })
    expect(spend).toHaveTextContent('Spent so far₹132')
    expect(spend).toHaveTextContent('Estimated to finish₹22.00')
  })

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

describe('deleting a contest', () => {
  it('is offered to an admin only', async () => {
    renderOverview({ roles: ['organiser'] })

    await screen.findByRole('heading', { name: 'Drawing 2026' })
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  /** Everything under it goes, so the name has to be typed before it will. */
  it('asks for the name to be typed, then deletes and returns to the list', async () => {
    const remove = vi
      .spyOn(api.evaluation, 'deleteEvaluation')
      .mockResolvedValue({ data: { ok: true }, meta: { request_id: null } })
    renderOverview()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Delete Drawing 2026?')
    const confirm = within(dialog).getByRole('button', { name: 'Delete contest' })
    expect(confirm).toBeDisabled()

    await user.type(within(dialog).getByLabelText(/to confirm/), 'Drawing 202')
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByLabelText(/to confirm/), '6')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    expect(remove).toHaveBeenCalledWith({ evaluationId: 'e-1' })
    expect(await screen.findByText('the drawing list')).toBeInTheDocument()
  })

  it('stays on the contest when the API refuses', async () => {
    vi.spyOn(api.evaluation, 'deleteEvaluation').mockRejectedValue(anApiError('conflict', 409))
    renderOverview()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.type(within(dialog).getByLabelText(/to confirm/), 'Drawing 2026')
    await user.click(within(dialog).getByRole('button', { name: 'Delete contest' }))

    expect(await screen.findByRole('heading', { name: 'Drawing 2026' })).toBeInTheDocument()
    expect(screen.queryByText('the drawing list')).toBeNull()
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

  it('shows the first students as they will be stored, and a loader while applying', async () => {
    let finish: (value: unknown) => void = () => {}
    vi.spyOn(api.evaluation, 'uploadMaster')
      .mockResolvedValueOnce({
        data: aReport({
          added: 1295,
          rejected: 0,
          rows: [],
          sample: [
            {
              row: 2,
              reg_no: 'ADD1792',
              name: 'RITHIKA.R',
              class_label: 'X - A2',
              school: 'THE AKSHAYA ACADEMY CAMPUS - MADURAI',
              state: 'TAMIL NADU',
              coordinator: 'RAVI KUMAR',
              action: 'added',
            },
          ],
        }),
        meta: { request_id: null },
      })
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)) as never)
    renderOverview()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Upload student master' }))
    await user.upload(screen.getByLabelText('Student master file'), MASTER)

    expect(
      await screen.findByRole('heading', { name: 'The first 1 of 1,295 students' }),
    ).toBeVisible()
    const sample = screen.getByRole('table')
    expect(within(sample).getByRole('row', { name: /ADD1792/ })).toHaveTextContent(
      'RITHIKA.RX - A2THE AKSHAYA ACADEMY CAMPUS - MADURAITAMIL NADURAVI KUMARNew',
    )
    expect(screen.getByText(MASTER.name)).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Apply 1295 students' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Adding 1,295 students…')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    finish({ data: aReport({ dry_run: false, added: 1295, rows: [] }), meta: { request_id: null } })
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

  it('lists every state with its students, and narrows the schools to one', async () => {
    renderOverview({ tree: [TAMIL_NADU, KERALA] })

    const states = await screen.findByRole('navigation', { name: 'States' })
    const all = within(states).getByRole('button', { name: /All states/ })
    expect(all).toHaveAttribute('aria-pressed', 'true')
    expect(all).toHaveTextContent('39')
    const tamil = within(states).getByRole('button', { name: /Tamil Nadu/ })
    expect(tamil).toHaveTextContent('29')
    expect(tamil).toHaveTextContent('74% of students')
    const schools = screen.getByRole('list', { name: 'Schools' })
    expect(within(schools).getByRole('button', { name: /GOVT SCHOOL/ })).toBeVisible()

    await userEvent.setup().click(within(states).getByRole('button', { name: /Kerala/ }))
    expect(within(schools).queryByRole('button', { name: /ACHYUTA/ })).toBeNull()
    expect(within(schools).getByRole('button', { name: /GOVT SCHOOL/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('puts the largest school first, shows the first five, and says how many more', async () => {
    const schools = Array.from({ length: 8 }, (_, i) =>
      folder(`s-${i}`, `SCHOOL ${i}, TOWN`, 'school', 10 + i),
    )
    renderOverview({ tree: [folder('ka', 'KARNATAKA', 'state', 108, schools), KERALA] })
    const user = userEvent.setup()

    const list = await screen.findByRole('list', { name: 'Schools' })
    const first = within(list).getAllByRole('button')[0]
    expect(first).toHaveTextContent('SCHOOL 7, TOWN')
    expect(within(list).queryByRole('button', { name: /SCHOOL 0, TOWN/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Show 4 more schools' }))
    expect(within(list).getByRole('button', { name: /SCHOOL 0, TOWN/ })).toBeVisible()

    await user.selectOptions(screen.getByLabelText('Order'), 'name')
    expect(within(list).getAllByRole('button')[0]).toHaveTextContent('GOVT SCHOOL')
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
    const section = await screen.findByRole('region', { name: 'Needs attention' })
    const banners = within(section).getAllByRole('listitem')
    expect(banners).toHaveLength(4)
    expect(
      within(section)
        .getByText(/students have no sheet/)
        .closest('li'),
    ).toHaveTextContent('25 students have no sheet.')
    expect(within(section).getByRole('link', { name: 'See who' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/students?status=missing',
    )
    expect(within(section).getByRole('link', { name: 'Resolve' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/entries?kind=duplicate',
    )
    expect(within(section).queryByText(/unknown label/)).toBeNull()
  })

  it('shows the three stages, each class, the check and recent activity', async () => {
    renderOverview({ tree: [TAMIL_NADU], dashboard: BUSY })
    const stages = await screen.findByRole('list', { name: 'Progress of the contest' })
    expect(stages).toHaveTextContent('Sheets received5 of 30')
    expect(stages).toHaveTextContent('Checked by a person1 50% of marked')
    expect(
      within(stages)
        .getByText(/Checked by a person/)
        .closest('li'),
    ).toHaveAttribute('title', expect.stringMatching(/A person checks the top 10 per class/))
    expect(within(stages).getByRole('link', { name: '2 in the check · 1 left' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/human-check',
    )
    expect(screen.getByRole('meter', { name: 'LKG received' })).toHaveAttribute(
      'aria-valuenow',
      '4',
    )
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
