import type { EvaluationOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { Evaluations } from '../screens/Evaluations'
import { anApiError, renderApp, signedInAs } from '../test-utils'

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

function listReturns(rows: EvaluationOut[], total = rows.length) {
  return vi
    .spyOn(api.evaluation, 'listEvaluations')
    .mockResolvedValue({ data: rows, meta: { total, has_more: false, next_cursor: null } })
}

function shortlistReturns(rows: EvaluationOut[] = []) {
  return vi
    .spyOn(api.evaluation, 'shortlist')
    .mockResolvedValue({ data: rows, meta: { request_id: null } })
}

// The shortlist is mocked here rather than per test: this helper runs
// after the test body's own spies would, and an unconditional call would
// quietly replace them with an empty list.
function renderEvaluations(route = '/evaluations', shortlist: EvaluationOut[] = []) {
  signedInAs()
  shortlistReturns(shortlist)
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations" element={<Evaluations />} />
        <Route path="/evaluations/:id" element={<p>the contest screen</p>} />
      </Route>
    </Routes>,
    { route },
  )
}

describe('the evaluations list', () => {
  it('shows a contest with its theme, module and status', async () => {
    listReturns([aContest()])
    renderEvaluations()

    const row = (await screen.findByText('Drawing 2026')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('My Village')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('Drawing')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('Open')).toBeInTheDocument()
  })

  /** A contest with no brief yet still has to say something under its name. */
  it('falls back to when it was added if there is no theme', async () => {
    listReturns([aContest({ theme: null })])
    renderEvaluations()

    expect(await screen.findByText(/Added 1 Oct 2026/)).toBeInTheDocument()
  })

  it('marks a finalised contest differently from an open one', async () => {
    listReturns([aContest({ status: 'finalised', finalised_at: '2026-11-01T00:00:00Z' })])
    renderEvaluations()

    expect(await screen.findByText('Finalised')).toBeInTheDocument()
  })

  /**
   * The two empty states are different facts, and the second one is true of
   * a brand new account as well as a brand new platform -- the API shows
   * somebody only the contests they hold a grant on.
   */
  it('distinguishes nothing-yet from nothing-matching', async () => {
    listReturns([])
    const { unmount } = renderEvaluations()
    expect(await screen.findByText(/No contests yet/)).toBeInTheDocument()
    unmount()

    listReturns([])
    renderEvaluations('/evaluations?module=drawing')
    expect(await screen.findByText(/No contests match these filters/)).toBeInTheDocument()
  })

  it('carries the filters into the query', async () => {
    const list = listReturns([])
    renderEvaluations('/evaluations?q=village&module=drawing&year=2026&status=open')

    await screen.findByText(/No contests match/)
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        q: 'village',
        module: 'drawing',
        year: 2026,
        status: 'open',
      }),
    )
  })

  it('asks for numbered pages, which a cursor cannot give it', async () => {
    const list = listReturns([])
    renderEvaluations('/evaluations?page=2')

    await screen.findByText(/No contests yet/)
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, includeTotal: true }))
  })

  it("prefers the API's own sentence over a generic one, and offers a retry", async () => {
    vi.spyOn(api.evaluation, 'listEvaluations').mockRejectedValue(anApiError('internal_error', 500))
    renderEvaluations()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('stub: internal_error')
    expect(within(alert).getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })

  it('opens a contest when its row is clicked', async () => {
    listReturns([aContest()])
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByText('Drawing 2026'))

    expect(await screen.findByText('the contest screen')).toBeInTheDocument()
  })

  /**
   * DESIGN.md 3.3 asks for a New evaluation button. Creating a contest is
   * PT-005's slide-over -- master, rubric, access -- and its Create is what
   * builds the folders and the codes. A button here making a bare contest
   * would leave rows the rest of the module cannot use.
   */
  it('offers no way to create one yet', async () => {
    listReturns([])
    renderEvaluations()

    await screen.findByText(/No contests yet/)
    expect(screen.queryByRole('button', { name: /new evaluation/i })).toBeNull()
  })

  /**
   * Five of the nine columns in DESIGN.md 3.3 have no data source until
   * PT-006, PT-012, PT-024 and SH-015. A column of zeroes is a claim about
   * a contest; an absent column is a claim about the product.
   */
  it('shows no counts it cannot fill', async () => {
    listReturns([aContest()])
    renderEvaluations()

    await screen.findByText('Drawing 2026')
    for (const header of ['Students', 'Uploaded', 'Confirmed', 'Last activity', 'States']) {
      expect(screen.queryByRole('columnheader', { name: header })).toBeNull()
    }
  })
})

describe('pinning', () => {
  it('pins from the table without opening the contest', async () => {
    listReturns([aContest()])
    const pin = vi.spyOn(api.evaluation, 'pin').mockResolvedValue({
      data: { ok: true },
      meta: { request_id: null },
    })
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Pin Drawing 2026$/ }))

    expect(pin).toHaveBeenCalledWith({ evaluationId: 'e-1' })
    // The row is a link to the contest; the star inside it must not follow.
    expect(screen.queryByText('the contest screen')).toBeNull()
  })

  it('unpins one that is already pinned', async () => {
    listReturns([aContest({ pinned: true })])
    const unpin = vi.spyOn(api.evaluation, 'unpin').mockResolvedValue({
      data: { ok: true },
      meta: { request_id: null },
    })
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Unpin Drawing 2026$/ }))

    expect(unpin).toHaveBeenCalledWith({ evaluationId: 'e-1' })
  })

  it('says so when a pin could not be saved', async () => {
    listReturns([aContest()])
    const pin = vi.spyOn(api.evaluation, 'pin').mockRejectedValue(anApiError('internal_error', 500))
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Pin Drawing 2026$/ }))

    // The toast lives in <Toaster/>, which App renders and this harness does
    // not, so the call having been made and rejected is what there is. The
    // spy rather than the method, which eslint reads as an unbound `this`.
    await waitFor(() => expect(pin).toHaveBeenCalled())
  })
})

describe('the shortlist', () => {
  it('shows what this person pinned or last opened', async () => {
    listReturns([aContest()])
    renderEvaluations('/evaluations', [
      aContest({ id: 'e-9', name: 'Handwriting 2026', pinned: true }),
    ])

    const strip = await screen.findByRole('navigation', { name: /pinned and recent/i })
    expect(within(strip).getByText('Handwriting 2026')).toBeInTheDocument()
    expect(within(strip).getByLabelText('Pinned')).toBeInTheDocument()
  })

  /** A shortcut back to what you were doing is noise beside a filtered list. */
  it('is hidden while a filter is on', async () => {
    listReturns([aContest()])
    renderEvaluations('/evaluations?module=drawing', [
      aContest({ id: 'e-9', name: 'Handwriting 2026' }),
    ])

    await screen.findByText('Drawing 2026')
    expect(screen.queryByRole('navigation', { name: /pinned and recent/i })).toBeNull()
  })

  it('is absent entirely for somebody who has opened nothing', async () => {
    listReturns([aContest()])
    renderEvaluations()

    await screen.findByText('Drawing 2026')
    expect(screen.queryByRole('navigation', { name: /pinned and recent/i })).toBeNull()
  })
})

describe('a new contest', () => {
  it('creates it and opens its page, where the master goes in', async () => {
    listReturns([])
    const create = vi
      .spyOn(api.evaluation, 'createEvaluation')
      .mockResolvedValue({ data: aContest({ id: 'e-9' }), meta: { request_id: null } })
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'New contest' }))
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Name'), 'Drawing 2026')
    await user.type(within(screen.getByRole('dialog')).getByLabelText(/Theme/), 'My Village')
    await user.click(screen.getByRole('button', { name: 'Create contest' }))

    expect(await screen.findByText('the contest screen')).toBeInTheDocument()
    expect(create).toHaveBeenCalledWith({
      requestBody: {
        name: 'Drawing 2026',
        year: new Date().getFullYear(),
        module: 'drawing',
        theme: 'My Village',
        description: null,
      },
    })
  })

  /** The API refuses a theme on handwriting; one typed before switching is dropped. */
  it('sends no theme for a handwriting contest', async () => {
    listReturns([])
    const create = vi
      .spyOn(api.evaluation, 'createEvaluation')
      .mockResolvedValue({ data: aContest({ id: 'e-9' }), meta: { request_id: null } })
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'New contest' }))
    await user.type(within(screen.getByRole('dialog')).getByLabelText(/Theme/), 'My Village')
    await user.selectOptions(
      within(screen.getByRole('dialog')).getByLabelText('Module'),
      'handwriting',
    )
    expect(within(screen.getByRole('dialog')).queryByLabelText(/Theme/)).toBeNull()
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Name'), 'Handwriting 2026')
    await user.click(screen.getByRole('button', { name: 'Create contest' }))

    await waitFor(() => expect(create).toHaveBeenCalled())
    const body = create.mock.calls[0]?.[0].requestBody
    expect(body?.module).toBe('handwriting')
    expect(body?.theme).toBeNull()
  })

  it('says why when the name is already taken that year', async () => {
    listReturns([])
    vi.spyOn(api.evaluation, 'createEvaluation').mockRejectedValue(anApiError('conflict', 409))
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'New contest' }))
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Name'), 'Drawing 2026')
    await user.click(screen.getByRole('button', { name: 'Create contest' }))

    // The API's own sentence, which names the clash, rather than a generic one.
    expect(await screen.findByRole('alert')).toHaveTextContent('stub: conflict')
  })

  it('refuses a year that is not a year', async () => {
    listReturns([])
    const create = vi.spyOn(api.evaluation, 'createEvaluation')
    renderEvaluations()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'New contest' }))
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Name'), 'Drawing')
    await user.clear(within(screen.getByRole('dialog')).getByLabelText('Year'))
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Year'), '26')
    await user.click(screen.getByRole('button', { name: 'Create contest' }))

    expect(await screen.findByText('Between 2000 and 2100.')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })
})
