import type { EvaluationOut, FolderNode, MasterReportOut, Role } from '@extraschool/api-client'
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

const KERALA: FolderNode = {
  id: 'f-1',
  parent_id: null,
  name: 'Kerala',
  kind: 'state',
  depth: 0,
  children: [
    { id: 'f-2', parent_id: 'f-1', name: 'Class 3', kind: 'class', depth: 1, children: [] },
    { id: 'f-3', parent_id: 'f-1', name: 'Class 4', kind: 'class', depth: 1, children: [] },
  ],
}

function renderOverview({
  contest = aContest(),
  tree = [] as FolderNode[],
  roles = ['admin'],
}: { contest?: EvaluationOut; tree?: FolderNode[]; roles?: Role[] } = {}) {
  signedInAs(aUser({ roles }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({
    data: contest,
    meta: { request_id: null },
  })
  vi.spyOn(api.evaluation, 'getTree').mockResolvedValue({ data: tree, meta: { request_id: null } })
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

  it('shows the states and the classes inside them', async () => {
    renderOverview({ tree: [KERALA] })

    const state = (await screen.findByText('Kerala')).closest('li')
    expect(state).not.toBeNull()
    expect(within(state as HTMLElement).getByText('Class 3')).toBeInTheDocument()
    expect(within(state as HTMLElement).getByText('Class 4')).toBeInTheDocument()
  })

  /** An empty card would read as a fault. This says where folders come from. */
  it('explains an empty tree rather than showing a blank card', async () => {
    renderOverview()
    expect(await screen.findByText(/built from the student master/i)).toBeInTheDocument()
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
  it('counts students on every folder and in total', async () => {
    const counted: FolderNode = {
      ...KERALA,
      students: 5,
      children: [
        { ...KERALA.children![0]!, students: 3 },
        { ...KERALA.children![1]!, students: 2 },
      ],
    }
    renderOverview({ tree: [counted] })

    expect(await screen.findByText('· 5 students')).toBeInTheDocument()
    const state = screen.getByText('Kerala').closest('li') as HTMLElement
    expect(within(state).getByText('3 students')).toBeInTheDocument()
  })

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
