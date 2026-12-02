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
  all: { 1: 22, 2: 21 },
  silent: 0,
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
      classChoice="1"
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
    expect(countsLine()).toContain('18 Round 1 words')
    expect(countsLine()).toContain('11 Round 2 words')

    await user.click(screen.getByRole('radio', { name: 'National Level' }))
    expect(countsLine()).toContain('14 Round 1 words')
  })

  it('starts on State Level at Round 1', () => {
    // State rather than National, because every Level 1 word is a state
    // word: it is the one default whose Level 1 pool is never empty.
    mount()
    expect(screen.getByRole('radio', { name: 'State Level' })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Round 1/ })).toBeChecked()
  })

  it('hands on what was chosen', async () => {
    const user = userEvent.setup()
    const { onChosen } = mount()

    await user.click(screen.getByRole('radio', { name: 'State Level' }))
    await user.click(screen.getByRole('radio', { name: /Round 2/ }))
    await user.click(screen.getByRole('button', { name: 'Start the call' }))

    expect(onChosen).toHaveBeenCalledWith({
      scope: 'state',
      startLevel: 2,
      classChoice: '1',
      // The competition's own number, shown in the field and sent as-is
      // unless the examiner changes it.
      wordsPerLevel: 10,
    })
  })

  it('shows how many words the chosen scope has at each level', async () => {
    const user = userEvent.setup()
    mount()
    expect(screen.getByText('18 words for Class 1')).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'National Level' }))
    expect(screen.getByText('14 words for Class 1')).toBeInTheDocument()
  })

  describe('what each level is', () => {
    it('describes the state first round as audio', () => {
      mount()
      expect(screen.getByText(/hears the word only/)).toBeInTheDocument()
    })

    it('describes the national first round as reading, with no audio', async () => {
      // These two lines were a fixed pair describing the state contest, so
      // choosing National promised a hall audio it would never hear.
      const user = userEvent.setup()
      mount()

      await user.click(screen.getByRole('radio', { name: 'National Level' }))

      expect(screen.getByText(/reads the pronunciation/i)).toBeInTheDocument()
      expect(screen.getByText(/Nothing is played/)).toBeInTheDocument()
      expect(screen.queryByText(/hears the word only/)).not.toBeInTheDocument()
    })

    it('describes both second rounds the same way', async () => {
      // Level 2 really is the same round in each contest: the word is
      // played and the meaning shown.
      const user = userEvent.setup()
      mount()
      expect(screen.getByText(/sees the meaning on screen/)).toBeInTheDocument()

      await user.click(screen.getByRole('radio', { name: 'National Level' }))
      expect(screen.getByText(/sees the meaning on screen/)).toBeInTheDocument()
    })
  })

  describe('how long Round 1 runs', () => {
    it('starts at the competition’s own number', () => {
      mount()
      expect(screen.getByLabelText('Words in Round 1')).toHaveValue(10)
    })

    it('steps up and down', async () => {
      const user = userEvent.setup()
      mount()

      await user.click(screen.getByRole('button', { name: 'One word more' }))
      expect(screen.getByLabelText('Words in Round 1')).toHaveValue(11)

      await user.click(screen.getByRole('button', { name: 'One word fewer' }))
      await user.click(screen.getByRole('button', { name: 'One word fewer' }))
      expect(screen.getByLabelText('Words in Round 1')).toHaveValue(9)
    })

    it('does not change the chosen level when stepped', async () => {
      // The reason the stepper is a sibling of the radio rather than inside
      // it: a click on minus that also selected Level 1 would move an
      // examiner who had chosen Level 2 back without saying so.
      const user = userEvent.setup()
      mount()

      await user.click(screen.getByRole('radio', { name: /Round 2/ }))
      await user.click(screen.getByRole('button', { name: 'One word more' }))

      expect(screen.getByRole('radio', { name: /Round 2/ })).toBeChecked()
      expect(screen.getByRole('radio', { name: /Round 1/ })).not.toBeChecked()
    })

    it('hands on the number that is on screen', async () => {
      const user = userEvent.setup()
      const { onChosen } = mount()

      await user.click(screen.getByRole('button', { name: 'One word more' }))
      await user.click(screen.getByRole('button', { name: 'Start the call' }))

      expect(onChosen).toHaveBeenCalledWith(expect.objectContaining({ wordsPerLevel: 11 }))
    })

    it('will not step below one', async () => {
      // A round of zero words would switch level before the first child
      // said anything.
      const user = userEvent.setup()
      mount()

      const down = screen.getByRole('button', { name: 'One word fewer' })
      for (let i = 0; i < 12; i += 1) await user.click(down)

      expect(screen.getByLabelText('Words in Round 1')).toHaveValue(1)
      expect(down).toBeDisabled()
    })
  })

  describe('an empty pool', () => {
    it('cannot be chosen at all', () => {
      // Letting it be picked only to fail at Start is a decision taken twice.
      mount({ ...counts, state: { 1: 0, 2: 0 } })
      expect(screen.getByRole('radio', { name: 'State Level' })).toBeDisabled()
    })

    it('blocks a level with nothing in it', async () => {
      const user = userEvent.setup()
      mount({ ...counts, national: { 1: 9, 2: 0 } })

      await user.click(screen.getByRole('radio', { name: 'National Level' }))
      expect(screen.getByRole('radio', { name: /Round 2/ })).toBeDisabled()
    })

    it('says what to do when a scope change empties the chosen level', async () => {
      // The route that actually reaches this: the level was picked while it
      // had words, and then the scope moved underneath it. An empty level
      // cannot be clicked directly -- its radio is disabled.
      const user = userEvent.setup()
      mount({ national: { 1: 0, 2: 5 }, state: { 1: 3, 2: 3 }, all: { 1: 3, 2: 8 }, silent: 0 })

      // State is selected by default and has 3 words at Round 1.
      expect(screen.getByRole('button', { name: 'Start the call' })).toBeEnabled()

      await user.click(screen.getByRole('radio', { name: 'National Level' }))

      expect(screen.getByRole('button', { name: 'Start the call' })).toBeDisabled()
      expect(screen.getByText(/no Round 1 words in this scope/)).toBeInTheDocument()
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
    expect(onClassChange).toHaveBeenCalledWith('4')
  })

  it('goes back to the word list', async () => {
    const user = userEvent.setup()
    const { onBack } = mount()
    await user.click(screen.getByRole('button', { name: /Back/ }))
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('draws without counts rather than showing nothing', () => {
    // getPoolCounts is one IPC hop; a blank screen for its duration is a
    // flash of nothing on the way to a session.
    mount(null)
    expect(screen.getByRole('button', { name: 'Start the call' })).toBeInTheDocument()
  })
})
