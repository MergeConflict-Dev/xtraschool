// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { AskedWord, Level, SessionView } from '../../shared/exam'
import type { ExaminerApi } from '../../shared/ipc'
import { Stage } from './Stage'

/**
 * The stage, with the speech engine and the main process stubbed out.
 *
 * The countdown and the keys are the parts that would fail quietly: a timer
 * that restarts on every render never reaches zero, and a Space press that
 * reaches both the orb and the window handler says the word twice. Neither
 * shows up in a screenshot.
 */

class FakeUtterance {
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  lang = ''
  rate = 1
  voice: unknown = null
  constructor(readonly text: string) {}
}

let spoken: FakeUtterance[]
let cancelled: number

/**
 * The stage speaks through Piper now, so these go through an `<audio>`
 * element rather than the synthesiser. The stub starts immediately, which
 * is what the play count hangs on: a word is counted when sound begins,
 * not when it is asked for.
 */
class FakeAudio {
  src = ''
  preload = ''
  currentTime = 0
  playbackRate = 1
  preservesPitch = false
  onplaying: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null

  play = () => {
    spokenWords.push(this.src)
    this.onplaying?.()
    return Promise.resolve()
  }
  pause = () => {
    cancelled += 1
  }
}

/** Blob urls the stage actually played. */
let spokenWords: string[]

function installSpeech() {
  spoken = []
  spokenWords = []
  cancelled = 0

  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:word', revokeObjectURL: vi.fn() })

  const synth = {
    getVoices: () => [],
    speak: (utterance: FakeUtterance) => {
      spoken.push(utterance)
      // Audio begins immediately in the stub. The real engine fires this
      // when sound actually starts, which is what the play count hangs on.
      utterance.onstart?.()
    },
    cancel: () => {
      cancelled += 1
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }

  vi.stubGlobal('speechSynthesis', synth)
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
}

function word(overrides: Partial<AskedWord> = {}): AskedWord {
  return {
    seq: 1,
    wordId: 'w10',
    word: 'alpha',
    meaning: 'the first one',
    phonetic: null,
    level: 1,
    plays: 0,
    ...overrides,
  }
}

function view(overrides: Partial<SessionView> = {}): SessionView {
  const current = overrides.current === undefined ? word() : overrides.current
  const level: Level = overrides.level ?? current?.level ?? 1
  return {
    id: 'session-1',
    scope: 'state',
    classChoice: '5',
    wordsPerLevel: 10,
    level,
    startedAt: '2026-11-08T10:00:00.000Z',
    current,
    asked: {
      1: current && level === 1 ? [current] : [],
      2: current && level === 2 ? [current] : [],
    },
    remaining: { 1: 5, 2: 5 },
    ...overrides,
  }
}

const examiner = {
  // Every word has audio: these tests are about the countdown and the keys,
  // not about what happens when Piper fails.
  getWordAudio: vi.fn((wordId: string) =>
    Promise.resolve({
      bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
      hash: wordId,
      voice: 'british' as const,
    }),
  ),

  // The stage reads the voice on mount and writes it when the examiner
  // switches. Without these the component throws before a word is drawn.
  getVoice: vi.fn(() => Promise.resolve('british' as const)),
  setVoice: vi.fn((voice: 'british' | 'indian') => Promise.resolve(voice)),
  playWord: vi.fn(),
  nextWord: vi.fn(),
  advanceLevel: vi.fn(),
  endSession: vi.fn(),

  // EX-010. The stage asks after the examiner's card on mount; without
  // these the component throws before it renders a word.
  getOverlayState: vi.fn(() => Promise.resolve({ open: true, protected: true, displayId: 1 })),
  listDisplays: vi.fn(() =>
    Promise.resolve([{ id: 1, label: 'Screen 1', primary: true, hasStage: true }]),
  ),
  moveOverlay: vi.fn(() =>
    Promise.resolve({ open: true, visible: true, protected: true, displayId: 2 }),
  ),
  onOverlayChanged: vi.fn(() => () => undefined),
  onOverlayCard: vi.fn(() => () => undefined),
} as unknown as ExaminerApi

beforeEach(() => {
  // Unstubbed here rather than in afterEach: vitest runs afterEach hooks in
  // reverse order, so this one would fire before testing-library's cleanup
  // and pull speechSynthesis out from under the unmount that still needs it.
  vi.unstubAllGlobals()
  vi.useRealTimers()

  installSpeech()
  vi.mocked(examiner.playWord).mockResolvedValue({ ok: true, value: view() })
  vi.mocked(examiner.nextWord).mockResolvedValue({ ok: true, value: view() })
  vi.mocked(examiner.advanceLevel).mockResolvedValue({ ok: true, value: view({ level: 2 }) })
  // Defaulted like the rest. Left unmocked it resolved undefined, so a press
  // nobody intended surfaced as an unhandled rejection inside whichever test
  // happened to be running -- which is how it was found.
  vi.mocked(examiner.endSession).mockResolvedValue({
    ok: true,
    value: { id: 'session-1', counts: { total: 0 } } as never,
  })
  // jsdom has no window.examiner; the preload is what provides it in the app.
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

function mount(session: SessionView = view()) {
  const onChange = vi.fn()
  const onEnded = vi.fn()
  render(<Stage session={session} onChange={onChange} onEnded={onEnded} />)
  return { onChange, onEnded }
}

/** TICK_MS in Stage.tsx. COUNTDOWN_FROM of these stand between a word and its audio. */
const TICK = 500
const COUNTDOWN_FROM = 3

/** Runs the countdown out. */
async function runCountdown() {
  for (let i = 0; i < COUNTDOWN_FROM; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TICK)
    })
  }
}

describe('Stage', () => {
  describe('the countdown', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    it('counts three, two, one and then plays', async () => {
      mount()

      // The count is inside the circle; the line above only names what is
      // about to happen.
      expect(screen.getByText(/Word will be played in/)).toBeInTheDocument()

      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('3')
      expect(spokenWords).toHaveLength(0)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('2')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('1')
      expect(spokenWords).toHaveLength(0)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      // The renderer plays bytes, not text, so what it said is no longer
      // visible from here -- that it played once is the point.
      expect(spokenWords).toHaveLength(1)
    })

    it('is over in a second and a half, not three', async () => {
      // Three seconds of silence before every word is dead time in front
      // of a room, and long enough that an examiner reaches for the circle
      // to cut it short. All three numbers still show.
      mount()

      // Two of the three, and nothing has played.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      expect(spokenWords).toHaveLength(0)

      // The third plays it. Driven at TICK rather than at a wall-clock
      // figure: if Stage went back to a one-second tick, 500 would not
      // reach the next number and this would fail.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      expect(spokenWords).toHaveLength(1)

      expect(COUNTDOWN_FROM * TICK).toBe(1500)
    })

    it('plays once, not once per render', async () => {
      // The trap this guards: holding the play callback in the effect's
      // dependencies restarts the timer whenever the parent re-renders, and
      // the word is either never played or played repeatedly.
      mount()
      await runCountdown()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      expect(spokenWords).toHaveLength(1)
    })

    it('counts the play only when the sound actually starts', async () => {
      mount()
      expect(examiner.playWord).not.toHaveBeenCalled()

      await runCountdown()
      expect(examiner.playWord).toHaveBeenCalledOnce()
    })

    it('starts again when a word is skipped before it ever played', async () => {
      // The engine gives the number back when a word is moved past unplayed
      // -- `#release` decrements `#seq` -- so the next word arrives wearing
      // the same one. Keyed on `seq` alone the turn stayed mounted, the
      // clock kept running, and the new word was spoken part way through a
      // count that belonged to the word before it.
      const { rerender } = render(<Stage session={view()} onChange={vi.fn()} onEnded={vi.fn()} />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(TICK)
      })
      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('2')

      // Same seq, different word: exactly what `next()` produces here.
      const skipped = word({ seq: 1, wordId: 'w11', word: 'bravo' })
      rerender(<Stage session={view({ current: skipped })} onChange={vi.fn()} onEnded={vi.fn()} />)

      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('3')
      expect(spokenWords).toHaveLength(0)
    })

    it('starts again from three for the next word', async () => {
      const { rerender } = render(<Stage session={view()} onChange={vi.fn()} onEnded={vi.fn()} />)
      await runCountdown()
      expect(spokenWords).toHaveLength(1)

      // A new word arrives as a new seq, which is what remounts the turn and
      // puts the countdown back to three without anything resetting it.
      const next = word({ seq: 2, wordId: 'w11', word: 'bravo' })
      rerender(<Stage session={view({ current: next })} onChange={vi.fn()} onEnded={vi.fn()} />)
      expect(screen.getByRole('button', { name: /play the word/i })).toHaveTextContent('3')

      await runCountdown()
      expect(spokenWords).toHaveLength(2)
    })
  })

  describe('replaying', () => {
    it('plays immediately when the orb is pressed, cutting the countdown', async () => {
      const user = userEvent.setup()
      mount()

      await user.click(screen.getByRole('button', { name: /play the word/i }))

      // The renderer plays bytes, not text, so what it said is no longer
      // visible from here -- that it played once is the point.
      expect(spokenWords).toHaveLength(1)
      // jsdom does not load the stylesheet, so the attribute the CSS hangs
      // off is what there is to assert on.
      expect(screen.getByText(/Word will be played in/)).toHaveAttribute('data-hidden')
    })

    it('replays on Space, and only once', async () => {
      // Space on a focused button already activates it. If the window
      // handler fired as well the word would be said twice from one press.
      const user = userEvent.setup()
      mount()

      await user.keyboard(' ')
      expect(spokenWords).toHaveLength(1)

      await user.click(screen.getByRole('button', { name: /play the word/i }))
      await user.keyboard(' ')
      expect(spokenWords).toHaveLength(3)
    })

    it('cancels whatever is speaking before starting again', async () => {
      const user = userEvent.setup()
      mount()

      await user.keyboard(' ')
      await user.keyboard(' ')
      expect(cancelled).toBeGreaterThanOrEqual(2)
    })

    it('names the play count on the orb, for anyone not watching it', () => {
      mount(view({ current: word({ plays: 2 }) }))
      expect(
        screen.getByRole('button', { name: 'Play the word again (2 so far)' }),
      ).toBeInTheDocument()
    })
  })

  describe('the keys', () => {
    it('moves on with N', async () => {
      const user = userEvent.setup()
      mount()

      await user.keyboard('n')
      expect(examiner.nextWord).toHaveBeenCalledOnce()
    })

    it('leaves the keys alone while a control has focus', async () => {
      const user = userEvent.setup()
      mount()

      // A real control has focus, so the window handler must stand down --
      // it bails on anything inside `button, select, input, textarea`.
      //
      // The speed slider, named, rather than a bare `user.tab()`. Tabbing
      // blind takes whatever comes first in the DOM: that used to be a
      // harmless control, and when End Session moved into the header it
      // became End Session, so this test ended the session to make a point
      // about replay. Next Word is no good either -- Space there really is
      // Next Word, which is the call being asserted against. A slider does
      // nothing with Space, which is what leaves the assertions meaning
      // what they say.
      screen.getByRole('slider').focus()
      await user.keyboard(' ')

      expect(spoken.length).toBeLessThanOrEqual(1)
      expect(examiner.nextWord).not.toHaveBeenCalled()
    })
  })

  describe('what the student sees', () => {
    it('never shows the word', () => {
      mount(view({ current: word({ word: 'xylophone' }) }))
      expect(screen.queryByText('xylophone')).not.toBeInTheDocument()
    })

    it('keeps the meaning off a Round 1 stage entirely', async () => {
      const user = userEvent.setup()
      mount(view({ current: word({ level: 1, plays: 0 }) }))

      await user.keyboard(' ')
      expect(screen.queryByText(/the first one/)).not.toBeInTheDocument()
      expect(screen.getByText('Listen carefully,')).toBeInTheDocument()
    })

    it('asks Round 1 for the meaning as well as the spelling', () => {
      // The child supplies it from memory -- the meaning is on the
      // examiner's card and never on this screen, which is the whole
      // difference between the two rounds. A child told only to spell will
      // spell and stop, so the instruction has to say both.
      mount(view({ current: word({ level: 1, plays: 0 }) }))

      // Both demands red, not just the spelling: a child scanning the line
      // from across a hall sees the red words first, and the meaning is a
      // second task rather than a note about the first.
      expect(screen.getByText('spell it right').tagName).toBe('EM')
      expect(screen.getByText('give the meaning').tagName).toBe('EM')
    })

    it('does not ask Round 2 for a meaning it is about to show', () => {
      mount(view({ current: word({ level: 2, plays: 0 }), level: 2 }))

      expect(screen.queryByText(/and give the meaning/)).not.toBeInTheDocument()
      expect(screen.getByText('Listen, read the meaning,')).toBeInTheDocument()
    })

    it('shows the Round 2 meaning only after the word has played', () => {
      const { rerender } = render(
        <Stage
          session={view({ current: word({ level: 2, plays: 0 }), level: 2 })}
          onChange={vi.fn()}
          onEnded={vi.fn()}
        />,
      )
      expect(screen.queryByText(/the first one/)).not.toBeInTheDocument()
      expect(screen.getByText('Listen, read the meaning,')).toBeInTheDocument()

      rerender(
        <Stage
          session={view({ current: word({ level: 2, plays: 1 }), level: 2 })}
          onChange={vi.fn()}
          onEnded={vi.fn()}
        />,
      )
      expect(screen.getByText(/the first one/)).toBeInTheDocument()
    })
  })

  describe('the national reading round', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    /** A word from that round: Round 1, carrying a transcription. */
    const reading = () =>
      view({
        scope: 'national',
        current: word({ phonetic: 'ˈæt.ləs', level: 1 }),
      })

    it('shows the transcription', () => {
      mount(reading())
      expect(screen.getByText('ˈæt.ləs')).toBeInTheDocument()
    })

    it('asks main for no audio at all, not even to warm the cache', () => {
      // Preloading one of these words made main look for a recording, fail,
      // and synthesise the whole thing with Piper -- for a round that plays
      // nothing. It also put "no Indian recording for this word" on the
      // examiner's card, about a voice that was never going to speak.
      mount(reading())
      expect(vi.mocked(examiner.getWordAudio)).not.toHaveBeenCalled()
    })

    it('never shows the word itself', () => {
      // The thing the student has to produce. It is on this screen because
      // the renderer needs it to speak in the other rounds, and the whole
      // job here is not to display it.
      mount(reading())
      expect(screen.queryByText('alpha')).not.toBeInTheDocument()
    })

    it('promises no audio and offers no way to play any', () => {
      mount(reading())
      expect(screen.queryByText(/will be played in/)).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Play the word/ })).not.toBeInTheDocument()
      expect(screen.queryByText(/to hear it again/)).not.toBeInTheDocument()
    })

    it('says nothing aloud, even after the countdown would have fired', async () => {
      // The countdown is the thing that plays a word by itself. A round
      // that still ran it would speak the answer to the hall.
      mount(reading())
      await runCountdown()
      expect(spokenWords).toHaveLength(0)
      expect(spoken).toHaveLength(0)
    })

    it('still records the word as put to the student', () => {
      // Showing it is how it is asked here. Without this the session would
      // record a round nobody was asked, and the round would never reach
      // its count: an unplayed word is dropped from `asked` entirely.
      //
      // Asserted on the call to main rather than on the state that comes
      // back, which is a promise and would need the test to flush it. The
      // call is the recording; the new view is just its answer.
      mount(reading())
      expect(examiner.playWord).toHaveBeenCalledOnce()
    })

    it('records it once, not once per render', () => {
      const { rerender } = render(
        <Stage session={reading()} onChange={vi.fn()} onEnded={vi.fn()} />,
      )
      rerender(<Stage session={reading()} onChange={vi.fn()} onEnded={vi.fn()} />)
      expect(examiner.playWord).toHaveBeenCalledOnce()
    })

    it('leaves the ordinary rounds alone', async () => {
      // Guarding against a fix that silenced everything.
      mount(view())
      await runCountdown()
      expect(spokenWords.length + spoken.length).toBeGreaterThan(0)
    })
  })

  describe('running out', () => {
    it('says so and drops the Next control', () => {
      mount(view({ current: null, remaining: { 1: 0, 2: 3 } }))

      expect(screen.getByText(/No more Round 1 words for this scope/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /next word/i })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /End Round 1/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /End Session/ })).toBeInTheDocument()
    })
  })

  describe('the header', () => {
    it('names the class the session is being run for', () => {
      mount(view({ classChoice: '9-12' }))

      // Beside the round and the scope in the one header pill, not
      // instead of either. ("Round 1" alone matches the footer tally
      // as well, which is why this reads the pill itself.)
      const pill = screen.getByText('Classes 9-12').parentElement
      expect(pill).toHaveTextContent('Round 1')
      expect(pill).toHaveTextContent('Classes 9-12')
      expect(pill).toHaveTextContent('State Level')
    })

    it('keeps the hidden card to itself', async () => {
      // A second screen, purely so the move control renders: it is the
      // proof that the overlay state has arrived. Without it nothing in
      // this corner draws at all and an absence proves nothing.
      vi.mocked(examiner.listDisplays).mockResolvedValueOnce([
        { id: 1, label: 'Screen 1', primary: true, hasStage: true },
        { id: 2, label: 'Screen 2', primary: false, hasStage: false },
      ])

      mount()
      await screen.findByRole('button', { name: /move to other screen/i })

      // The card being hidden is the normal state, and this screen faces
      // a hall: a green pill about a window the room cannot see is a line
      // of text for nobody.
      expect(screen.queryByText(/card hidden from the share/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/do not share/i)).not.toBeInTheDocument()
    })

    it('says so loudly when the card is not hidden', async () => {
      vi.mocked(examiner.getOverlayState).mockResolvedValueOnce({
        open: true,
        protected: false,
        displayId: 1,
      })

      mount()

      expect(await screen.findByText(/card is NOT hidden/i)).toBeInTheDocument()
    })
  })

  describe('the controls', () => {
    /*
     * In the top bar, not the footer. It ends the session outright and asks
     * nothing first, and it used to sit beside Next Word -- the one button
     * pressed once per word, all session, in a hall. Opposite corner.
     */
    it('keeps End Session away from Next Word', () => {
      mount()

      const end = screen.getByRole('button', { name: /End Session/ })
      expect(end.closest('.stage__bar')).not.toBeNull()
      expect(end.closest('.stage__controls')).toBeNull()
    })

    /*
     * The press alone must not end anything. It is the only irreversible
     * control on the stage and it sits where a hurried hand can reach it.
     */
    it('asks before ending, and ends nothing if the dialog is dismissed', async () => {
      const user = userEvent.setup()
      const { onEnded } = mount()

      await user.click(screen.getByRole('button', { name: 'End Session' }))
      expect(await screen.findByText(/End this session\?/)).toBeInTheDocument()
      expect(examiner.endSession).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(examiner.endSession).not.toHaveBeenCalled()
      expect(onEnded).not.toHaveBeenCalled()
    })

    /*
     * "Are you sure?" is a question nobody can answer. The counts are what
     * an examiner who meant Next Word would actually notice.
     */
    it('counts up what the session has asked', async () => {
      const user = userEvent.setup()
      const asked = [word({ level: 1, seq: 1 }), word({ level: 1, seq: 2 })]
      mount(view({ level: 1, asked: { 1: asked, 2: [] } }))

      await user.click(screen.getByRole('button', { name: 'End Session' }))

      // Read off the tally as a whole. Each line is a <b> and its label, so
      // querying for "2" alone finds both Round 1 and the total and fails
      // on the ambiguity rather than on anything being wrong.
      const tally = (await screen.findByRole('alertdialog')).querySelector('.stage__tally')
      expect(tally?.textContent).toMatch(/2\s*asked in Round 1/)
      expect(tally?.textContent).toMatch(/0\s*asked in Round 2/)
      expect(tally?.textContent).toMatch(/2\s*in total/)
    })

    it('ends the session and hands back the summary', async () => {
      const user = userEvent.setup()
      const summary = { id: 'session-1', counts: { total: 2 } }
      vi.mocked(examiner.endSession).mockResolvedValue({
        ok: true,
        value: summary as never,
      })

      const { onEnded } = mount()
      await user.click(screen.getByRole('button', { name: 'End Session' }))
      await user.click(await screen.findByRole('button', { name: 'End session' }))

      expect(onEnded).toHaveBeenCalledWith(summary)
      // Nothing should still be talking over the summary screen.
      expect(cancelled).toBeGreaterThan(0)
    })

    /*
     * Round 1 ends itself on the tenth word, so for an ordinary session this
     * button only ever offered to do what was about to happen anyway -- next
     * to Next Word, where ending the round six words early is one misclick.
     */
    it('is not offered while a word is on screen', () => {
      mount()

      expect(screen.queryByRole('button', { name: /End Round 1/ })).not.toBeInTheDocument()
    })

    /*
     * The case that keeps it. Fewer than ten Round 1 words for this class and
     * scope means `current` is null and the count never reaches ten, so
     * nothing advances on its own. Without the button the round is a dead end.
     */
    it('is offered, and switches level, once Round 1 has run dry', async () => {
      const user = userEvent.setup()
      const { onChange } = mount(view({ current: null, level: 1 }))

      await user.click(screen.getByRole('button', { name: /End Round 1/ }))
      expect(examiner.advanceLevel).toHaveBeenCalledOnce()
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ level: 2 }))
    })
  })
})

describe('choosing a voice', () => {
  /**
   * Two voices since 2026-11-23. The toggle is on the stage rather than at
   * setup because an examiner judges a voice by hearing it in the room,
   * and the room is here. What that costs is the possibility of switching
   * mid-session, so these pin the parts that keep it honest.
   */

  const spoken = (over: Record<string, unknown> = {}) => ({
    bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    hash: 'h',
    voice: 'british' as const,
    ...over,
  })

  afterEach(() => {
    // Restored, not merely cleared: a mockResolvedValue set in one test
    // outlives it, and the next test then sees a fallback that never
    // happened.
    vi.mocked(examiner.getWordAudio).mockImplementation((wordId: string) =>
      Promise.resolve(spoken({ hash: wordId })),
    )
  })

  it('offers no voice chooser while only one voice is selectable', async () => {
    // Hidden, not removed. A radio group of one asks a question with a
    // single answer, in front of a room. Offering both again is adding
    // British back to SELECTABLE_VOICES, and this assertion is what will
    // fail first when somebody does -- which is the reminder to restore
    // the two tests below it.
    mount()

    await screen.findByRole('button', { name: /play the word/i })
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'British voice' })).not.toBeInTheDocument()
  })

  it('speaks in the Indian voice without being asked', async () => {
    // The point of hiding the chooser: every hall sounds the same, and the
    // examiner does not have to get it right.
    mount()

    await waitFor(() =>
      expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalledWith(expect.any(String), 'indian'),
    )
  })

  // The note itself now lives on the examiner's card, which the room cannot
  // see; main puts it there when it serves the audio. See main/overlay.ts.
  it('keeps the fallback off the stage, where the room would read it', async () => {
    vi.mocked(examiner.getVoice).mockResolvedValueOnce('indian')
    vi.mocked(examiner.getWordAudio).mockResolvedValue(spoken({ fellBack: true }))

    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: /play the word/i }))

    await waitFor(() => expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalled())
    expect(screen.queryByText(/no indian recording/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/read in british/i)).not.toBeInTheDocument()
  })

  it('says nothing when the voice asked for is the voice that spoke', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: /play the word/i }))

    await waitFor(() => expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalled())
    expect(screen.queryByText(/no indian recording/i)).not.toBeInTheDocument()
  })
})
