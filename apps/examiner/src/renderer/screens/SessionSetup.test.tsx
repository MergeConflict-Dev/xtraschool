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
  // Setup no longer starts the session: EX-017's pre-flight card stands
  // between the choice and the stage, so this hands the choice on.
  const onChosen = vi.fn()
  const onBack = vi.fn()
  const onClassChange = vi.fn()
  render(
    <SessionSetup
      counts={pool}
      classNumber={1}
      onClassChange={onClassChange}
      onChosen={onChosen}
      onBack={onBack}
    />,
  )
  return { onChosen, onBack, onClassChange }
}

describe('SessionSetup', () => {
  it('shows the counts for the chosen scope', async () => {
    // The prototype puts one counts line under the chips rather than a set
    // of numbers on each, so this follows the selection.
    // The numbers sit in their own <strong>, so the line has to be read
    // whole rather than matched as one text node.
    const countsLine = () =>
      document.querySelector('.setup__counts')?.textContent?.replace(/\s+/g, ' ') ?? ''

    const user = userEvent.setup()
    mount()
    expect(countsLine()).toContain('22 Level 1 words')
    expect(countsLine()).toContain('21 Level 2 words')

    await user.click(screen.getByRole('radio', { name: 'National' }))
    expect(countsLine()).toContain('14 Level 1 words')
  })

  it('starts on National + State at Level 1', () => {
    mount()
    expect(screen.getByRole('radio', { name: 'Both' })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Level 1/ })).toBeChecked()
  })

  it('hands on what was chosen', async () => {
    const user = userEvent.setup()
    const { onChosen } = mount()

    await user.click(screen.getByRole('radio', { name: 'State' }))
    await user.click(screen.getByRole('radio', { name: /Level 2/ }))
    await user.click(screen.getByRole('button', { name: 'Start the call' }))

    expect(onChosen).toHaveBeenCalledWith({ scope: 'state', startLevel: 2, classNumber: 1 })
  })

  it('shows how many words the chosen scope has at each level', async () => {
    const user = userEvent.setup()
    mount()
    expect(screen.getByText('22 words for Class 1')).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'National' }))
    expect(screen.getByText('14 words for Class 1')).toBeInTheDocument()
  })

  describe('an empty pool', () => {
    it('cannot be chosen at all', () => {
      // Letting it be picked only to fail at Start is a decision taken twice.
      mount({ ...counts, state: { 1: 0, 2: 0 } })
      expect(screen.getByRole('radio', { name: 'State' })).toBeDisabled()
    })

    it('blocks a level with nothing in it', async () => {
      const user = userEvent.setup()
      mount({ ...counts, national: { 1: 9, 2: 0 } })

      await user.click(screen.getByRole('radio', { name: 'National' }))
      expect(screen.getByRole('radio', { name: /Level 2/ })).toBeDisabled()
    })

    it('says what to do when a scope change empties the chosen level', async () => {
      // The route that actually reaches this: the level was picked while it
      // had words, and then the scope moved underneath it. An empty level
      // cannot be clicked directly -- its radio is disabled.
      const user = userEvent.setup()
      mount({ national: { 1: 0, 2: 5 }, state: { 1: 3, 2: 3 }, both: { 1: 3, 2: 8 } })

      // Level 1 is selected by default and has 3 words under 'both'.
      expect(screen.getByRole('button', { name: 'Start the call' })).toBeEnabled()

      await user.click(screen.getByRole('radio', { name: 'National' }))

      expect(screen.getByRole('button', { name: 'Start the call' })).toBeDisabled()
      expect(screen.getByText(/no Level 1 words in this scope/)).toBeInTheDocument()
    })
  })

  it('explains what will happen before it happens', () => {
    // "How it works" is the third card in the prototype's layout, and it is
    // the only place the examiner is told the overlay hides the word.
    mount()
    expect(screen.getByText(/hidden from the\s+student/)).toBeInTheDocument()
  })

  it('only asks words from the chosen class', async () => {
    const user = userEvent.setup()
    const { onClassChange } = mount()

    await user.selectOptions(screen.getByLabelText('Class'), '4')

    // The counts are per class, so the parent reloads them rather than the
    // screen filtering numbers it already has.
    expect(onClassChange).toHaveBeenCalledWith(4)
  })

  it('goes back to the word list', async () => {
    const user = userEvent.setup()
    const { onBack } = mount()
    await user.click(screen.getByRole('button', { name: /Word list/ }))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('draws without counts rather than showing nothing', () => {
    // getPoolCounts is one IPC hop; a blank screen for its duration is a
    // flash of nothing on the way to a session.
    mount(null)
    expect(screen.getByRole('button', { name: 'Start the call' })).toBeInTheDocument()
  })
})
