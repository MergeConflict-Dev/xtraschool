// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '../test-setup'
import { LevelIntro } from './LevelIntro'

/**
 * The slide that opens each round.
 *
 * What is worth asserting here is not the layout but the promises: the four
 * rounds say different things, and two of them say different things about
 * how long the round is. A child is told this and then held to it.
 */

function mount(props: Partial<Parameters<typeof LevelIntro>[0]> = {}) {
  const onStart = vi.fn()
  const rendered = render(
    <LevelIntro scope="state" level={1} wordsPerLevel={10} onStart={onStart} {...props} />,
  )
  return { onStart, ...rendered }
}

describe('LevelIntro', () => {
  it('states the fixed length of a first round', () => {
    mount()
    expect(screen.getByText('10 words')).toBeInTheDocument()
  })

  it('calls the second round a minimum', () => {
    // The deck's own distinction. A child told "10 words" and then asked an
    // eleventh has been told something untrue, and it is the eleventh word
    // that decides the round.
    mount({ level: 2 })
    expect(screen.getByText('Minimum 10 words')).toBeInTheDocument()
  })

  it('counts in the session, not in the deck', () => {
    // An examiner who set fifteen is told fifteen. Hard-coding ten would
    // make the screen disagree with the round it is introducing.
    mount({ wordsPerLevel: 15 })
    expect(screen.getByText('15 words')).toBeInTheDocument()
  })

  it('says a single word in the singular', () => {
    mount({ wordsPerLevel: 1 })
    expect(screen.getByText('1 word')).toBeInTheDocument()
  })

  it('tells the national first round that nothing is played', () => {
    // The round the student spells from a transcription. Promising audio
    // here would have a hall waiting for a sound that never comes.
    mount({ scope: 'national', level: 1 })
    expect(screen.getByText(/Pronunciation Key/)).toBeInTheDocument()
    expect(screen.getByText('Nothing is played aloud.')).toBeInTheDocument()
    expect(screen.queryByText(/play the audio/)).not.toBeInTheDocument()
  })

  it('tells the state first round that the audio is played', () => {
    mount({ scope: 'state', level: 1 })
    expect(screen.getByText('The examiner will play the audio of each word.')).toBeInTheDocument()
    expect(screen.queryByText(/phonetic/i)).not.toBeInTheDocument()
  })

  describe('the worked example', () => {
    it('shows a transcription for the round that reads one', () => {
      mount({ scope: 'national', level: 1 })
      expect(screen.getByText('On screen')).toBeInTheDocument()
      expect(screen.getByText('/bəˈnɑːnə/')).toBeInTheDocument()
      expect(screen.queryByText('You hear')).not.toBeInTheDocument()
    })

    it('shows audio and a meaning for the round that plays one', () => {
      mount({ level: 2 })
      expect(screen.getByText('You hear')).toBeInTheDocument()
      expect(screen.getByText('a long curved fruit with yellow skin')).toBeInTheDocument()
    })

    it('uses a word that is in no class list', () => {
      // A real word here is a word the next child might be asked, and one
      // of them would have read the answer off the instructions.
      mount()
      expect(screen.getByText('banana')).toBeInTheDocument()
    })

    it('does not put a real input on the stage', () => {
      // The spelling box is an illustration. A real field invites somebody
      // to type into it and takes the focus the Begin button wants.
      const { container } = mount()
      expect(container.querySelector('input')).toBeNull()
    })
  })

  it('does not start the round until the examiner says so', async () => {
    // The point of the screen: it waits. An intro that advanced on a timer
    // would start a contest while somebody was still reading it out.
    const user = userEvent.setup()
    const { onStart } = mount()
    expect(onStart).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Begin round 1/i }))
    expect(onStart).toHaveBeenCalledOnce()
  })
})
