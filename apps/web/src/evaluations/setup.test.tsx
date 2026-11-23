import type { EvaluationOut, PaperOut, RubricsOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationSetup } from '../screens/EvaluationSetup'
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

function aPaper(overrides: Partial<PaperOut> = {}): PaperOut {
  return {
    id: 'p-1',
    name: 'Classes VII-VIII · Water colour',
    classes: [7, 8],
    class_labels: ['Class VII', 'Class VIII'],
    version: 1,
    criteria: [
      { key: 'use_only_watercolours', name: 'Use only watercolours', max: 3, guide: '' },
      { key: 'no_markers', name: 'No markers or sketch pens', max: 3, guide: '' },
    ],
    total: 6,
    students: 40,
    scored: 0,
    stale: 0,
    saved_at: '2026-11-23T00:00:00Z',
    ...overrides,
  }
}

const CLASSES: RubricsOut['classes'] = [
  { key: -2, label: 'LKG', students: 12, paper_id: null },
  { key: 7, label: 'Class VII', students: 25, paper_id: 'p-1' },
  { key: 8, label: 'Class VIII', students: 15, paper_id: 'p-1' },
  { key: 9, label: 'Class IX', students: 0, paper_id: 'p-2' },
]

function render(
  rubrics: RubricsOut,
  { roles = ['organiser'], route = '/evaluations/e-1/setup' } = {},
) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  const list = vi
    .spyOn(api.evaluation, 'listRubrics')
    .mockResolvedValue({ data: rubrics, meta: META })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/setup" element={<EvaluationSetup />} />
      </Route>
    </Routes>,
    { route },
  )
  return { list }
}

describe('setup: question papers (PT-018)', () => {
  it('offers the standard criteria on a new drawing contest', async () => {
    const load = vi.spyOn(api.evaluation, 'loadStandardRubrics').mockResolvedValue({
      data: { papers: [], classes: [], can_load_standard: false },
      meta: META,
    })
    render({ papers: [], classes: CLASSES, can_load_standard: true })

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Load the Doodles Derby criteria' }))
    expect(load).toHaveBeenCalledWith({ evaluationId: 'e-1' })
  })

  it('shows a paper with its criteria, total and the classes that sit it', async () => {
    render({ papers: [aPaper()], classes: CLASSES, can_load_standard: false })

    expect(await screen.findByLabelText('Criterion 1')).toHaveValue('Use only watercolours')
    expect(screen.getByLabelText('Out of 6')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Class VIIs*25$/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // On another paper: not this one's to take.
    expect(screen.getByRole('button', { name: /^Class IX/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Classes VII, VIII · out of 6/ })).toBeInTheDocument()
  })

  it('warns about classes with students that sit no paper', async () => {
    render({ papers: [aPaper()], classes: CLASSES, can_load_standard: false })
    expect(await screen.findByText(/sits no paper yet/)).toHaveTextContent('LKG (12)')
  })

  it('saves a changed paper, and Cancel puts the draft back', async () => {
    const update = vi.spyOn(api.evaluation, 'updateRubric').mockResolvedValue({
      data: { paper: aPaper({ total: 7 }), new_version: false },
      meta: META,
    })
    render({ papers: [aPaper()], classes: CLASSES, can_load_standard: false })
    const user = userEvent.setup()

    const marks = await screen.findByLabelText('Marks for criterion 2')
    await user.clear(marks)
    await user.type(marks, '4')
    expect(screen.getByLabelText('Out of 7')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Out of 6')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Marks for criterion 2'), '{Backspace}4')
    await user.click(screen.getByRole('button', { name: 'Save paper' }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        rubricId: 'p-1',
        requestBody: {
          name: 'Classes VII-VIII · Water colour',
          classes: [7, 8],
          criteria: [
            { name: 'Use only watercolours', max: 3, guide: '' },
            { name: 'No markers or sketch pens', max: 4, guide: '' },
          ],
        },
      }),
    )
  })

  it('asks first when the change will make a new version', async () => {
    const update = vi.spyOn(api.evaluation, 'updateRubric').mockResolvedValue({
      data: { paper: aPaper({ version: 2 }), new_version: true },
      meta: META,
    })
    render({ papers: [aPaper({ scored: 30 })], classes: CLASSES, can_load_standard: false })
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Marks for criterion 1'), '{Backspace}2')
    await user.click(screen.getByRole('button', { name: 'Save paper' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Save as version 2?' })
    expect(dialog).toHaveTextContent('30 sheets have been marked on version 1')
    expect(update).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Save version 2' }))
    await waitFor(() => expect(update).toHaveBeenCalled())
  })

  it('says how many sheets wait to be re-marked', async () => {
    render({
      papers: [aPaper({ version: 2, stale: 12 })],
      classes: CLASSES,
      can_load_standard: false,
    })
    expect(await screen.findByText(/12 sheets were marked on an earlier version/)).toBeVisible()
    expect(screen.getByText('12 to re-mark')).toBeInTheDocument()
  })

  it('is read-only for a viewer', async () => {
    render(
      { papers: [aPaper()], classes: CLASSES, can_load_standard: false },
      { roles: ['viewer'] },
    )
    expect(await screen.findByLabelText('Criterion 1')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Save paper' })).toBeNull()
    expect(screen.queryByRole('button', { name: '+ Add a paper' })).toBeNull()
  })
})
