// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { PoolCounts } from '../../shared/exam'
import type { ExaminerApi } from '../../shared/ipc'
import { SessionSetup } from './SessionSetup'

/**
 * Session setup (EX-007).
 *
 * The counts are the point of this screen. An examiner picking a scope is
 * deciding what pool a child will be drawn from, and the one thing they must
 * not discover afterwards is that it was nearly empty -- so the tests that
 * matter are the ones about an empty pool being unpickable rather than
 * merely unfortunate.
 */

const counts: PoolCounts = {
  national: { 1: 14, 2: 18 },
  state: { 1: 18, 2: 11 },
  both: { 1: 22, 2: 21 },
}

const examiner = { startSession: vi.fn() } as unknown as ExaminerApi

beforeEach(() => {
  vi.mocked(examiner.startSession).mockResolvedValue({
    ok: true,
    value: { id: 's1' } as never,
  })
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

function mount(pool: PoolCounts | null = counts) {
  const onStarted = vi.fn()
  const onBack = vi.fn()
  render(<SessionSetup counts={pool} onStarted={onStarted} onBack={onBack} />)
  return { onStarted, onBack }
}

describe('SessionSetup', () => {
  it('shows the counts on every scope', () => {
    mount()
    expect(screen.getByText('L1 22 · L2 21')).toBeInTheDocument()
    expect(screen.getByText('L1 14 · L2 18')).toBeInTheDocument()
    expect(screen.getByText('L1 18 · L2 11')).toBeInTheDocument()
  })

  it('starts on National + State at Level 1', () => {
    mount()
    expect(screen.getByRole('radio', { name: /Every word on this computer/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Level 1/ })).toBeChecked()
  })

  it('starts the session with what was chosen', async () => {
    const user = userEvent.setup()
    const { onStarted } = mount()

    await user.click(screen.getByRole('radio', { name: /State words and shared ones/ }))
    await user.click(screen.getByRole('radio', { name: /Level 2/ }))
    await user.click(screen.getByRole('button', { name: 'Start the session' }))

    expect(examiner.startSession).toHaveBeenCalledWith({ scope: 'state', startLevel: 2 })
    expect(onStarted).toHaveBeenCalledOnce()
  })

  it('shows how many words the chosen scope has at each level', async () => {
    const user = userEvent.setup()
    mount()
    expect(screen.getByText('22 words in this scope')).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: /National words and shared ones/ }))
    expect(screen.getByText('14 words in this scope')).toBeInTheDocument()
  })

  describe('an empty pool', () => {
    it('cannot be chosen at all', () => {
      // Letting it be picked only to fail at Start is a decision taken twice.
      mount({ ...counts, state: { 1: 0, 2: 0 } })
      expect(screen.getByRole('radio', { name: /State words and shared ones/ })).toBeDisabled()
    })

    it('blocks a level with nothing in it', async () => {
      const user = userEvent.setup()
      mount({ ...counts, national: { 1: 9, 2: 0 } })

      await user.click(screen.getByRole('radio', { name: /National words and shared ones/ }))
      expect(screen.getByRole('radio', { name: /Level 2/ })).toBeDisabled()
    })

    it('says what to do when a scope change empties the chosen level', async () => {
      // The route that actually reaches this: the level was picked while it
      // had words, and then the scope moved underneath it. An empty level
      // cannot be clicked directly -- its radio is disabled.
      const user = userEvent.setup()
      mount({ national: { 1: 0, 2: 5 }, state: { 1: 3, 2: 3 }, both: { 1: 3, 2: 8 } })

      // Level 1 is selected by default and has 3 words under 'both'.
      expect(screen.getByRole('button', { name: 'Start the session' })).toBeEnabled()

      await user.click(screen.getByRole('radio', { name: /National words and shared ones/ }))

      expect(screen.getByRole('button', { name: 'Start the session' })).toBeDisabled()
      expect(screen.getByText(/no Level 1 words in this scope/)).toBeInTheDocument()
    })
  })

  it('reports a refusal from the engine', async () => {
    vi.mocked(examiner.startSession).mockResolvedValue({
      ok: false,
      error: { code: 'no_words', message: 'No words for that level and scope.' },
    } as never)
    const user = userEvent.setup()
    const { onStarted } = mount()

    await user.click(screen.getByRole('button', { name: 'Start the session' }))
    expect(await screen.findByText('No words for that level and scope.')).toBeInTheDocument()
    expect(onStarted).not.toHaveBeenCalled()
  })

  it('explains what will happen before it happens', () => {
    // The rule that surprises people: a word moved past before it plays is
    // not counted. Better read here than discovered in the summary.
    mount()
    expect(screen.getByText(/not\s+counted as asked/)).toBeInTheDocument()
  })

  it('goes back to the word list', async () => {
    const user = userEvent.setup()
    const { onBack } = mount()
    await user.click(screen.getByRole('button', { name: '← Word list' }))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('draws without counts rather than showing nothing', () => {
    // getPoolCounts is one IPC hop; a blank screen for its duration is a
    // flash of nothing on the way to a session.
    mount(null)
    expect(screen.getByRole('button', { name: 'Start the session' })).toBeInTheDocument()
  })
})
