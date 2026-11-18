import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { anApiError, renderApp, signedInAs } from '../test-utils'
import { Modules } from './Modules'

function wordsTotal(total: number | null) {
  return vi.spyOn(api.spellbee, 'listWords').mockResolvedValue({ data: [], meta: { total } })
}

function contestsTotal(total: number | null) {
  return vi
    .spyOn(api.evaluation, 'listEvaluations')
    .mockResolvedValue({ data: [], meta: { total } })
}

function renderModules(state?: unknown) {
  signedInAs()
  return renderApp(
    <Routes>
      <Route path="/modules" element={<Modules />} />
      <Route path="/spell-bee" element={<p>spell bee screen</p>} />
      <Route path="/evaluations" element={<p>evaluations screen</p>} />
    </Routes>,
    { route: '/modules', ...(state !== undefined ? { state } : {}) },
  )
}

describe('Modules', () => {
  // Both cards count now, so a test that mocks only one would leave the
  // other calling an API that is not there. `null`, not 0: zero is a claim,
  // and a test that does not care about contests should not have the card
  // asserting there are none. A test that does care re-mocks it.
  beforeEach(() => {
    contestsTotal(null)
  })

  it('shows the word count on the Spell Bee card', async () => {
    wordsTotal(1840)
    renderModules()

    expect(await screen.findByText('1,840')).toBeInTheDocument()
    expect(screen.getByText('words')).toBeInTheDocument()
  })

  it('says "word" for exactly one', async () => {
    wordsTotal(1)
    renderModules()

    expect(await screen.findByText('word')).toBeInTheDocument()
  })

  it('asks for the total explicitly, because the API only counts on request', async () => {
    const listWords = wordsTotal(12)
    renderModules()

    await screen.findByText('12')
    expect(listWords).toHaveBeenCalledWith(expect.objectContaining({ includeTotal: true }))
  })

  it('asks for one row, not a page of words it will not show', async () => {
    const listWords = wordsTotal(12)
    renderModules()

    await screen.findByText('12')
    expect(listWords).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }))
  })

  it('says the count is unavailable rather than showing zero when the call fails', async () => {
    // Zero would be a claim: that the portal reached the API and there are
    // no words. Someone would go looking for the import button.
    vi.spyOn(api.spellbee, 'listWords').mockRejectedValue(anApiError('internal_error', 500))
    renderModules()

    expect(await screen.findByText(/count unavailable/i)).toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('links the Spell Bee card to its screen', async () => {
    wordsTotal(5)
    renderModules()

    const link = await screen.findByRole('link', { name: /spell bee/i })
    expect(link).toHaveAttribute('href', '/spell-bee')
  })

  /**
   * It used to say "Not yet built" and link nowhere, which was the honest
   * claim while PT-003 did not exist. It does now, so the card counts and
   * links like Spell Bee's -- and the count is per reader, because the API
   * shows somebody only the contests they hold a grant on.
   */
  it('links the Evaluation card to its screen, with a count', async () => {
    wordsTotal(5)
    contestsTotal(3)
    renderModules()

    const link = await screen.findByRole('link', { name: /evaluation/i })
    expect(link).toHaveAttribute('href', '/evaluations')
    expect(await screen.findByText('3')).toBeInTheDocument()
    expect(screen.getByText('contests')).toBeInTheDocument()
    expect(screen.queryByText(/not yet built/i)).toBeNull()
  })

  it('says "contest" for exactly one', async () => {
    wordsTotal(5)
    contestsTotal(1)
    renderModules()

    expect(await screen.findByText('contest')).toBeInTheDocument()
  })

  it('explains a role redirect when it is sent one', async () => {
    wordsTotal(5)
    renderModules({ deniedTo: 'Administrator' })

    expect(await screen.findByRole('alert')).toHaveTextContent(/Administrator/)
  })
})
