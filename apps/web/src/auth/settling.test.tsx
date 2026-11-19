import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Settling } from './guards'

/**
 * The API scales to zero, so the first session check after a quiet spell
 * can take eight seconds. A blank page for that long reads as a broken
 * site; a spinner on every fast check reads as a flicker.
 */
describe('while the session is being checked', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows nothing at first, so a fast check does not flicker', () => {
    render(<Settling />)
    expect(screen.queryByText(/Loading/)).toBeNull()
  })

  it('says it is loading after half a second, and why after a few more', async () => {
    render(<Settling />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(screen.getByText('Loading ExtraSchool…')).toBeInTheDocument()
    expect(screen.queryByText(/waking up/)).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    expect(screen.getByText(/waking up after a quiet spell/)).toBeInTheDocument()
  })
})
