import type {
  CardOut,
  EntryOut,
  EvaluationOut,
  HumanCheckOut,
  ReviewOut,
} from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationHumanCheck } from '../screens/EvaluationHumanCheck'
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

function aSummary(overrides: Partial<HumanCheckOut['summary']> = {}): HumanCheckOut {
  return {
    rule: { top_n: 10, top_scope: 'class', include_flagged: true, sample_pct: 5 },
    summary: {
      marked: 120,
      not_marked: 4,
      in_check: 30,
      to_check: 28,
      checked: 2,
      flagged: 0,
      confirmed: 0,
      outside: 90,
      top: 20,
      ai_flagged: 6,
      sample: 6,
      acceptable: 22,
      ...overrides,
    },
  }
}

const CARD: CardOut = {
  entry_id: 'en-1',
  student: 'DHANISH A',
  reg_no: 'ADW1001',
  class_label: 'I - A1',
  school: 'ACHYUTA PUBLIC SCHOOL',
  state: 'TAMIL NADU',
  sheets: 1,
  ai_total: '3.500',
  final_total: '3.500',
  out_of: 4,
  rank: 1,
  rank_in: 'Class I',
  why: ['top'],
  ai_flags: [],
  status: 'to_check',
}

const REVIEW: ReviewOut = {
  card: CARD,
  ai_result_id: 'ai-1',
  paper: 'Classes I-III',
  version: 1,
  provider: 'fake',
  model: 'fake-v1',
  note: 'Neat and well coloured.',
  confidence: 0.82,
  criteria: [
    {
      key: 'tracing',
      name: 'Proper tracing',
      max: 2,
      guide: '',
      ai_mark: '2.000',
      ai_reason: 'Done well throughout.',
      final_mark: '2.000',
    },
    {
      key: 'colouring',
      name: 'Colouring without gaps',
      max: 2,
      guide: '',
      ai_mark: '1.500',
      ai_reason: 'A few gaps.',
      final_mark: '1.500',
    },
  ],
  reason: null,
  history: [],
}

const ENTRY: EntryOut = {
  id: 'en-1',
  student: {
    id: 's-1',
    name: 'DHANISH A',
    reg_no: 'ADW1001',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
  },
  sheet_count: 1,
  duplicate: false,
  batch_id: 'b-1',
  filename: 'bundle.pdf',
  created_at: '2026-11-20T00:00:00Z',
  pages: [
    {
      id: 'p-1',
      page_number: 1,
      reading: 'matched',
      reg_no: 'ADW1001',
      joined_by: 'code',
      image_url: 'https://storage.googleapis.com/x/page.jpg',
    },
  ],
  others: [],
}

function render(
  summary: HumanCheckOut = aSummary(),
  { roles = ['organiser'], cards = [CARD] }: { roles?: string[]; cards?: CardOut[] } = {},
) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: CONTEST, meta: META })
  vi.spyOn(api.evaluation, 'humanCheckSummary').mockResolvedValue({ data: summary, meta: META })
  vi.spyOn(api.evaluation, 'entryScoreOptions').mockResolvedValue({
    data: { sections: [], regions: [], schools: [], coordinators: ['RAVI KUMAR', ''] },
    meta: META,
  })
  vi.spyOn(api.evaluation, 'humanCheckQueue').mockResolvedValue({
    data: cards,
    meta: { ...META, next_cursor: null, has_more: false, total: cards.length },
  })
  vi.spyOn(api.evaluation, 'getReview').mockResolvedValue({ data: REVIEW, meta: META })
  vi.spyOn(api.evaluation, 'getEntry').mockResolvedValue({ data: ENTRY, meta: META })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/human-check" element={<EvaluationHumanCheck />} />
      </Route>
    </Routes>,
    { route: '/evaluations/e-1/human-check' },
  )
}

describe('human check (PT-025)', () => {
  it('says who gets checked and opens the first card', async () => {
    render()
    expect((await screen.findByText('Who gets checked:')).closest('p')).toHaveTextContent(
      'Who gets checked: the top 10 in each class, everything the AI flagged and a 5% sample of the rest.',
    )
    expect(await screen.findByRole('heading', { name: 'DHANISH A' })).toBeVisible()
    expect(screen.getByText('AI rank: 1st in Class I')).toBeVisible()
    expect(screen.getByText(/Confidence 82%/)).toBeVisible()
    expect(screen.getByRole('progressbar', { name: 'Checked so far' })).toHaveAttribute(
      'aria-valuenow',
      '2',
    )
    expect(screen.getByText('7% checked')).toBeVisible()
    expect(screen.getByText(/of 1$/)).toHaveTextContent('1 of 1')
    expect(await screen.findByRole('img', { name: 'Sheet 1 of DHANISH A' })).toBeVisible()
  })

  it('narrows the queue to one coordinator', async () => {
    render()
    const queue = vi.spyOn(api.evaluation, 'humanCheckQueue')
    await userEvent.setup().selectOptions(await screen.findByLabelText('Coordinator'), 'RAVI KUMAR')
    await waitFor(() =>
      expect(queue).toHaveBeenLastCalledWith(
        expect.objectContaining({ coordinator: 'RAVI KUMAR', page: 1 }),
      ),
    )
  })

  it('accepts the AI marks', async () => {
    const accept = vi.spyOn(api.evaluation, 'acceptMarks').mockResolvedValue({
      data: { ...REVIEW, card: { ...CARD, status: 'checked' } },
      meta: META,
    })
    render()
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: /^Accept AI marks A$/ }))
    await waitFor(() =>
      expect(accept).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        entryId: 'en-1',
        requestBody: { ai_result_id: 'ai-1' },
      }),
    )
  })

  it('asks why before saving marks that differ from the AI', async () => {
    const save = vi
      .spyOn(api.evaluation, 'saveMarks')
      .mockResolvedValue({ data: REVIEW, meta: META })
    render()
    const user = userEvent.setup()
    const colouring = await screen.findByLabelText('Final mark for Colouring without gaps')
    await user.clear(colouring)
    await user.type(colouring, '1')
    expect(screen.getByText('−0.5 vs AI')).toBeVisible()
    expect(screen.getByRole('button', { name: /^Accept AI marks A$/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Save my marks' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Say why your marks differ from the AI's.",
    )
    expect(save).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Why your marks differ'), 'Gaps at the edges.')
    await user.click(screen.getByRole('button', { name: 'Save my marks' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        entryId: 'en-1',
        requestBody: {
          ai_result_id: 'ai-1',
          marks: { tracing: '2', colouring: '1' },
          reason: 'Gaps at the edges.',
        },
      }),
    )
  })

  it('confirms the marks outside the check after asking', async () => {
    const confirm = vi
      .spyOn(api.evaluation, 'bulkConfirm')
      .mockResolvedValue({ data: { count: 90 }, meta: META })
    render()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Confirm AI marks · 90' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: "Confirm the AI's marks on 90 submissions?",
    })
    expect(confirm).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Confirm 90' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledWith({ evaluationId: 'e-1' }))
  })

  it('lets an organiser change the rule', async () => {
    const setRule = vi.spyOn(api.evaluation, 'setHumanCheckRule').mockResolvedValue({
      data: { top_n: 3, top_scope: 'state', include_flagged: true, sample_pct: 5 },
      meta: META,
    })
    render()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    const top = screen.getByLabelText('Top')
    await user.clear(top)
    await user.type(top, '3')
    await user.selectOptions(screen.getByLabelText('In'), 'state')
    await user.click(screen.getByRole('button', { name: 'Save rule' }))
    await waitFor(() =>
      expect(setRule).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        requestBody: { top_n: 3, top_scope: 'state', include_flagged: true, sample_pct: 5 },
      }),
    )
  })

  it('is read-only for a viewer', async () => {
    render(aSummary(), { roles: ['viewer'] })
    expect(await screen.findByRole('heading', { name: 'DHANISH A' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^Accept AI marks A$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirm AI marks/ })).toBeNull()
  })

  it('sends you to Evaluate when nothing is marked', async () => {
    render(aSummary({ marked: 0, in_check: 0, to_check: 0, checked: 0, outside: 0 }))
    expect(await screen.findByText(/Nothing is marked yet/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Evaluate' })).toHaveAttribute(
      'href',
      '/evaluations/e-1/evaluate',
    )
  })
})

describe('compare two (PT-029)', () => {
  const NILA: CardOut = {
    ...CARD,
    entry_id: 'en-2',
    student: 'NILA S',
    reg_no: 'ADW1002',
    ai_total: '3.000',
    final_total: '3.000',
    rank: 2,
  }
  const RIYA: CardOut = {
    ...CARD,
    entry_id: 'en-3',
    student: 'RIYA K',
    reg_no: 'ADW1003',
    ai_total: '2.000',
    final_total: '2.000',
    rank: 3,
  }
  const reviewOf = (card: CardOut, colouring: string, paper = 'Classes I-III'): ReviewOut => ({
    ...REVIEW,
    card,
    paper,
    ai_result_id: `ai-${card.entry_id}`,
    criteria: [
      { ...REVIEW.criteria[0]!, final_mark: '2.000' },
      { ...REVIEW.criteria[1]!, final_mark: colouring },
    ],
  })

  function renderCompare(reviews: Record<string, ReviewOut>) {
    render(aSummary(), { cards: [CARD, NILA, RIYA] })
    vi.spyOn(api.evaluation, 'getReview').mockImplementation(
      ({ entryId }) => Promise.resolve({ data: reviews[entryId]!, meta: META }) as never,
    )
  }

  const REVIEWS = {
    'en-1': reviewOf(CARD, '1.500'),
    'en-2': reviewOf(NILA, '1.000'),
    'en-3': reviewOf(RIYA, '0.000'),
  }

  it('puts the open submission and the next one side by side', async () => {
    renderCompare(REVIEWS)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'DHANISH A' })
    await user.click(screen.getByRole('tab', { name: 'Compare two' }))

    const compare = await screen.findByRole('region', { name: 'Compare two submissions' })
    expect(await within(compare).findByRole('heading', { name: 'DHANISH A' })).toBeVisible()
    expect(await within(compare).findByRole('heading', { name: 'NILA S' })).toBeVisible()
    expect(await within(compare).findByText('DHANISH A is ahead by 0.5.')).toBeVisible()
    const colouring = within(compare).getByRole('row', { name: /Colouring without gaps/ })
    expect(within(colouring).getByText('1.5')).toHaveAttribute('data-lead', 'true')
    expect(within(colouring).getByText('1')).not.toHaveAttribute('data-lead')
    // Nothing is decided here.
    expect(screen.queryByRole('button', { name: /^Accept AI marks A$/ })).toBeNull()
  })

  it('fills the chosen side from the list, and swaps when it is the other side', async () => {
    renderCompare(REVIEWS)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'DHANISH A' })
    await user.click(screen.getByRole('tab', { name: 'Compare two' }))
    const compare = await screen.findByRole('region', { name: 'Compare two submissions' })
    const list = screen.getByRole('list', { name: 'Submissions to check' })

    // B is chosen first: RIYA replaces NILA.
    await user.click(within(list).getByRole('button', { name: /RIYA K/ }))
    expect(await within(compare).findByRole('heading', { name: 'RIYA K' })).toBeVisible()
    expect(within(compare).queryByRole('heading', { name: 'NILA S' })).toBeNull()

    // Choose A, then pick B's submission: the two change sides.
    await user.click(within(compare).getByRole('button', { name: 'Pick another for A' }))
    await user.click(within(list).getByRole('button', { name: /RIYA K/ }))
    expect(await within(compare).findByRole('group', { name: 'A: RIYA K' })).toBeVisible()
    expect(await within(compare).findByRole('group', { name: 'B: DHANISH A' })).toBeVisible()
  })

  it('opens one of the two to decide', async () => {
    renderCompare(REVIEWS)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'DHANISH A' })
    await user.click(screen.getByRole('tab', { name: 'Compare two' }))
    const pane = await screen.findByRole('group', { name: 'B: NILA S' })
    await user.click(within(pane).getByRole('button', { name: 'Open to decide' }))
    expect(screen.queryByRole('region', { name: 'Compare two submissions' })).toBeNull()
    expect(await screen.findByRole('heading', { name: 'NILA S' })).toBeVisible()
    expect(screen.getByRole('button', { name: /^Accept AI marks A$/ })).toBeVisible()
  })

  it('compares by share when the two are on different papers', async () => {
    renderCompare({ ...REVIEWS, 'en-2': reviewOf(NILA, '1.000', 'Classes IV-VI') })
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'DHANISH A' })
    await user.click(screen.getByRole('tab', { name: 'Compare two' }))
    expect(
      await screen.findByText(
        'A and B are on different papers (Classes I-III; Classes IV-VI), so their criteria differ. As a share of the marks, A has 88% and B has 75%.',
      ),
    ).toBeVisible()
  })
})
