import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { anApiError, renderApp, signedInAs } from '../test-utils'
import { Modules } from './Modules'

function wordsTotal(total: number | null) {
  return vi.spyOn(api.spellbee, 'listWords').mockResolvedValue({ data: [], meta: { total } })
}

function renderModules(state?: unknown) {
  signedInAs()
  return renderApp(
    <Routes>
      <Route path="/modules" element={<Modules />} />
      <Route path="/spell-bee" element={<p>spell bee screen</p>} />
    </Routes>,
    { route: '/modules', ...(state !== undefined ? { state } : {}) },
  )
}

describe('Modules', () => {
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

  it('does not link the Evaluation card anywhere, because there is nothing behind it', async () => {
    wordsTotal(5)
    renderModules()

    await screen.findByText('5')
    expect(screen.queryByRole('link', { name: /evaluation/i })).not.toBeInTheDocument()
    expect(screen.getByText(/not yet built/i)).toBeInTheDocument()
  })

  it('explains a role redirect when it is sent one', async () => {
    wordsTotal(5)
    renderModules({ deniedTo: 'Administrator' })

    expect(await screen.findByRole('alert')).toHaveTextContent(/Administrator/)
  })
})
