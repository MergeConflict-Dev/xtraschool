import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { Button, toast } from '@extraschool/ui'

import type { AskedWord, Level, SessionSummary, SessionView } from '../../shared/exam'
import { useSpeech } from '../hooks/useSpeech'

/**
 * What the student sees (DESIGN.md 4.5).
 *
 * The word itself is never on this screen. At Level 1 the student hears it
 * and nothing else; at Level 2 the meaning appears once it has been played.
 * The examiner reads the word from their own window, which EX-010 adds with
 * content protection so it stays off the shared screen. Until then the
 * examiner is working by ear, which is enough to try this but not to run a
 * real session.
 *
 * Audio is speech synthesis for now -- EX-011's fallback path, arriving early
 * because EX-004 cannot download the real recordings until PT-042 exists.
 */

const COUNTDOWN_FROM = 3

const SCOPE_LABEL = {
  national: 'National',
  state: 'State',
  both: 'National + State',
} as const

const INSTRUCTION: Record<Level, string> = {
  1: 'Listen carefully, then spell the word',
  2: 'Listen, read the meaning, then spell the word',
}

export interface StageProps {
  session: SessionView
  onChange: (session: SessionView) => void
  onEnded: (summary: SessionSummary) => void
}

export function Stage({ session, onChange, onEnded }: StageProps) {
  const speech = useSpeech()
  const [busy, setBusy] = useState(false)
  const current = session.current

  const run = useCallback(async (action: () => Promise<{ ok: boolean }>, after?: () => void) => {
    setBusy(true)
    try {
      await action()
      after?.()
    } finally {
      setBusy(false)
    }
  }, [])

  /** Speaks the word, and tells the engine only once it is actually audible. */
  const play = useCallback(() => {
    if (!current) return
    speech.speak(current.word, {
      onStart: () => {
        void window.examiner.playWord().then((result) => {
          if (result.ok) onChange(result.value)
        })
      },
    })
  }, [current, speech, onChange])

  const next = useCallback(() => {
    speech.cancel()
    void run(async () => {
      const result = await window.examiner.nextWord()
      if (result.ok) onChange(result.value)
      return result
    })
  }, [run, speech, onChange])

  const switchLevel = useCallback(() => {
    speech.cancel()
    void run(async () => {
      const result = await window.examiner.switchLevel()
      if (result.ok) {
        onChange(result.value)
        if (!result.value.current) {
          toast(`No Level ${result.value.level} words left for this scope.`, { tone: 'warning' })
        }
      }
      return result
    })
  }, [run, speech, onChange])

  const end = useCallback(() => {
    speech.cancel()
    void run(async () => {
      const result = await window.examiner.endSession()
      if (result.ok) onEnded(result.value)
      return result
    })
  }, [run, speech, onEnded])

  const other: Level = session.level === 1 ? 2 : 1
  const askedHere = session.asked[session.level]

  return (
    <div className="stage">
      <header className="stage__bar">
        <span className={`stage__level stage__level--${session.level}`}>Level {session.level}</span>
        <span className="stage__scope">{SCOPE_LABEL[session.scope]}</span>
        <span className="stage__count">Word {askedHere.length}</span>
        <span className="stage__asked">
          <span>Asked</span>
          <strong>
            L1 {session.asked[1].length} · L2 {session.asked[2].length}
          </strong>
        </span>
      </header>

      <Dots words={askedHere} currentSeq={current?.seq ?? null} />

      {current ? (
        <WordTurn
          // Remounting per word is what resets the countdown. The alternative
          // is an effect that reaches in to reset it, which is the same thing
          // with more moving parts.
          key={current.seq}
          word={current}
          speaking={speech.speaking}
          onPlay={play}
          onNext={next}
        />
      ) : (
        <main className="stage__centre">
          <p className="stage__instruction">No more Level {session.level} words for this scope</p>
          <p className="stage__hint">
            Switch to Level {other}, or end the session and see the summary.
          </p>
        </main>
      )}

      <div className="stage__controls">
        {current && (
          <Button variant="primary" size="stage" disabled={busy} onClick={next}>
            Next word <kbd className="stage__kbd">N</kbd>
          </Button>
        )}
        <Button size="stage" disabled={busy} onClick={switchLevel}>
          {session.level === 1 ? 'End Level 1 · start Level 2' : 'Back to Level 1'}
        </Button>
        <Button size="stage" disabled={busy} onClick={end}>
          End session
        </Button>
      </div>

      <footer className="stage__foot">
        <span>
          Level {session.level} · <strong>{askedHere.length}</strong>{' '}
          {askedHere.length === 1 ? 'word' : 'words'} so far
        </span>

        <label className="stage__voice">
          <span>Voice</span>
          <select
            value={speech.voiceName ?? ''}
            disabled={speech.voices.length === 0}
            onChange={(event) => {
              speech.setVoiceName(event.target.value)
            }}
          >
            {speech.voices.length === 0 ? (
              <option value="">No voices installed</option>
            ) : (
              speech.voices.map((voice) => (
                <option key={voice.name} value={voice.name}>
                  {voice.name}
                </option>
              ))
            )}
          </select>
        </label>
      </footer>

      {speech.voices.length > 0 && !speech.britishAvailable && (
        <p className="stage__notice">
          This computer has no British voice installed, so the word is read in an American accent.
          EX-011 replaces this with the same recording for every student.
        </p>
      )}
    </div>
  )
}

/** One dot per word asked at this level, the last one lit. */
function Dots({ words, currentSeq }: { words: AskedWord[]; currentSeq: number | null }) {
  return (
    <div className="stage__dots" aria-hidden="true">
      {words.map((word) => (
        <i key={word.seq} className={word.seq === currentSeq ? 'is-current' : undefined} />
      ))}
    </div>
  )
}

interface WordTurnProps {
  word: AskedWord
  speaking: boolean
  onPlay: () => void
  onNext: () => void
}

/**
 * One word's turn on the stage: the countdown, the orb, and the keys.
 *
 * Mounted fresh for each word, so the countdown is simply its initial state.
 */
function WordTurn({ word, speaking, onPlay, onNext }: WordTurnProps) {
  const [remaining, setRemaining] = useState(COUNTDOWN_FROM)

  // Held in a ref so the countdown does not restart every time one of these
  // is rebuilt -- a timer that resets on each render never reaches zero.
  const handlers = useRef({ onPlay, onNext })
  useEffect(() => {
    handlers.current = { onPlay, onNext }
  })

  useEffect(() => {
    if (remaining <= 0) return

    const id = setTimeout(() => {
      if (remaining > 1) {
        setRemaining(remaining - 1)
      } else {
        setRemaining(0)
        handlers.current.onPlay()
      }
    }, 1000)

    return () => {
      clearTimeout(id)
    }
  }, [remaining])

  const replay = useCallback(() => {
    // Cuts the countdown short. An examiner who presses play is ready now.
    setRemaining(0)
    handlers.current.onPlay()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // A focused button already answers Space and Enter; intercepting here
      // too would fire the control and the replay from one press.
      const target = event.target
      if (target instanceof HTMLElement && target.closest('button, select, input, textarea')) {
        return
      }

      if (event.key === ' ') {
        event.preventDefault()
        replay()
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault()
        handlers.current.onNext()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [replay])

  const counting = remaining > 0

  return (
    <main className="stage__centre">
      <p className="stage__instruction">{INSTRUCTION[word.level]}</p>

      <p className="stage__countdown" data-hidden={!counting || undefined}>
        Word will be played in <b>{Math.max(remaining, 1)}</b>
      </p>

      <button
        type="button"
        className="stage__orb"
        data-speaking={speaking || undefined}
        data-dimmed={counting || undefined}
        onClick={replay}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          // Stops a Space press reaching the window handler as well, which
          // would play the word twice from one key.
          if (event.key === ' ') event.stopPropagation()
        }}
        aria-label={
          word.plays === 0 ? 'Play the word' : `Play the word again (${word.plays} so far)`
        }
      >
        <span className="stage__bars" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      </button>

      <p className="stage__hint">
        Press the circle or <kbd className="stage__kbd">Space</kbd> to hear it again · {word.plays}{' '}
        {word.plays === 1 ? 'play' : 'plays'}
      </p>

      {word.level === 2 && word.plays > 0 && (
        <p className="stage__meaning">
          <em>Meaning</em> {word.meaning ?? 'No meaning was recorded for this word.'}
        </p>
      )}
    </main>
  )
}
