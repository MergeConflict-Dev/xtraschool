import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { Button, toast } from '@extraschool/ui'

import type { AskedWord, Level, SessionSummary, SessionView } from '../../shared/exam'
import { DEFAULT_VOICE, SELECTABLE_VOICES, VOICE_LABEL, type Voice } from '../../shared/voice'
import { useOverlay } from '../hooks/useOverlay'
import { DEFAULT_RATE, MAX_RATE, MIN_RATE, useWordAudio } from '../hooks/useWordAudio'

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
} as const

const INSTRUCTION: Record<Level, string> = {
  1: 'Listen carefully, then spell the word',
  2: 'Listen, read the meaning, then spell the word',
}

/**
 * The national first round is read, not heard.
 *
 * Decided on the word rather than on the session's scope: the word is what
 * the stage has, and a word carrying a transcription is a word from that
 * round. It also means a session that somehow mixes the two cannot show a
 * silent word with a countdown promising audio.
 */
function isReadingRound(word: AskedWord): boolean {
  return word.level === 1 && word.phonetic !== null
}

const READING_INSTRUCTION = 'Read the pronunciation, then spell the word'

export interface StageProps {
  session: SessionView
  onChange: (session: SessionView) => void
  onEnded: (summary: SessionSummary) => void
}

export function Stage({ session, onChange, onEnded }: StageProps) {
  // Read once and kept here, because the toggle sits on the stage: the
  // examiner can change it between words, and the next word has to be
  // asked for in whatever it says now.
  const [voice, setVoice] = useState<Voice>(DEFAULT_VOICE)
  useEffect(() => {
    void window.examiner.getVoice().then(setVoice)
  }, [])

  const audio = useWordAudio(voice)
  const overlay = useOverlay()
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

  /** Plays the word, and tells the engine only once it is actually audible. */
  /**
   * Records that the word was put to the student.
   *
   * Separate from playing it, because the two came apart with the national
   * reading round: there the word is shown and never spoken, and it still
   * has to be recorded. Left joined, that round would either stay silent
   * and unrecorded -- `plays` at zero, every word dropped from `asked` by
   * `#release`, the round never reaching its count -- or get recorded by
   * speaking the answer to the hall.
   */
  const markAsked = useCallback(() => {
    void window.examiner.playWord().then((result) => {
      if (result.ok) onChange(result.value)
    })
  }, [onChange])

  const play = useCallback(() => {
    if (!current) return
    // Recorded when sound actually starts, not when it is asked for: a word
    // that failed to play is a word the child did not hear.
    audio.play(current.wordId, { onStart: markAsked })
  }, [current, audio, markAsked])

  // The next word is fetched while this one is being spelled, so the orb
  // never waits on the disk with a room watching.
  useEffect(() => {
    const upcoming = session.asked[session.level]
    const last = upcoming[upcoming.length - 1]
    if (last) audio.preload(last.wordId)
  }, [session.asked, session.level, audio])

  const next = useCallback(() => {
    audio.cancel()
    void run(async () => {
      const result = await window.examiner.nextWord()
      if (result.ok) onChange(result.value)
      return result
    })
  }, [run, audio, onChange])

  const advanceLevel = useCallback(() => {
    audio.cancel()
    void run(async () => {
      const result = await window.examiner.advanceLevel()
      if (result.ok) {
        onChange(result.value)
        if (!result.value.current) {
          toast(`No Level ${result.value.level} words left for this scope.`, { tone: 'warning' })
        }
      }
      return result
    })
  }, [run, audio, onChange])

  const end = useCallback(() => {
    audio.cancel()
    void run(async () => {
      const result = await window.examiner.endSession()
      if (result.ok) onEnded(result.value)
      return result
    })
  }, [run, audio, onEnded])

  const other: Level = session.level === 1 ? 2 : 1
  const askedHere = session.asked[session.level]

  return (
    <div className="stage">
      <header className="stage__bar">
        <span className={`stage__level stage__level--${session.level}`}>Level {session.level}</span>
        <span className="stage__scope">{SCOPE_LABEL[session.scope]}</span>
        <span className="stage__count">Word {askedHere.length}</span>
        <OverlayControl overlay={overlay} />
      </header>

      <Dots words={askedHere} currentSeq={current?.seq ?? null} />

      {current ? (
        <WordTurn
          // Remounting per word is what resets the countdown. The alternative
          // is an effect that reaches in to reset it, which is the same thing
          // with more moving parts.
          key={current.seq}
          word={current}
          speaking={audio.speaking}
          onPlay={play}
          onShown={markAsked}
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
        {/* Only while there is a level left to go to. This offered "Back to
            Level 1" on Level 2 and a session could return to a round it had
            already finished -- not something to be one click away in front
            of a room, by accident or otherwise.

            Gone rather than disabled: a greyed-out control in a hall is a
            question nobody can answer, and the only thing left to do on
            Level 2 is end the session, which is the button beside it. */}
        {session.level === 1 && (
          <Button size="stage" disabled={busy} onClick={advanceLevel}>
            End Level 1 · start Level 2
          </Button>
        )}
        <Button size="stage" disabled={busy} onClick={end}>
          End session
        </Button>
      </div>

      <footer className="stage__foot">
        {/* The running totals, as a scoreboard rather than a sentence.
            They were "Asked L1 3 · L2 0" in 13px grey at the top of the
            screen: an examiner glancing up mid-session could not read it,
            and it is the one number they are tracking. Both levels are
            always shown, because the question is usually "how many have we
            done altogether", not "how many at this level". */}
        <div className="stage__score">
          <ScoreBox level={1} asked={session.asked[1].length} live={session.level === 1} />
          <ScoreBox level={2} asked={session.asked[2].length} live={session.level === 2} />
        </div>

        {/* Voice, above speed. On the stage rather than at setup because an
            examiner judges it by hearing it in the room, and the room is
            here. It takes effect on the next play, so a replay of the word
            already on screen says it in the newly chosen voice.

            Only the Indian voice is offered now, so the chooser is not
            drawn at all -- a radio group of one is a control that asks a
            question with one answer, in front of a room. The note below it
            still is: British remains the fallback, and a word spoken in it
            still has to be explained. Offering both again is adding
            British back to SELECTABLE_VOICES; this comes back by itself. */}
        <div className="stage__voice" role="radiogroup" aria-label="Voice">
          {SELECTABLE_VOICES.length > 1 && <span>Voice</span>}
          {(SELECTABLE_VOICES.length > 1 ? SELECTABLE_VOICES : []).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={voice === option}
              data-selected={voice === option || undefined}
              onClick={() => {
                setVoice(option)
                // Persisted in main, so the choice survives the next
                // student and the next launch.
                void window.examiner.setVoice(option)
              }}
            >
              {VOICE_LABEL[option]}
            </button>
          ))}
          {/* Said plainly, because otherwise the examiner has no way to
              know. Asked for the Indian voice with no recording on this
              machine, that one word is spoken by Piper instead -- and a
              word that sounds different for no visible reason is the kind
              of thing that gets queried after the contest. */}
          {audio.spokenBy?.fellBack && (
            <span className="stage__voiceNote">
              No Indian recording for that word yet, so it was read in British.
            </span>
          )}
        </div>

        {/* Speed. A child who missed a word usually wants it slower rather
            than said by somebody else, so this stays the control nearest
            to hand. */}
        <label className="stage__speed">
          <span>Speed</span>
          <input
            type="range"
            min={MIN_RATE}
            max={MAX_RATE}
            step={0.05}
            value={audio.rate}
            onChange={(event) => audio.setRate(Number(event.target.value))}
            aria-label="Speed of the spoken word"
          />
          <output>{audio.rate.toFixed(2)}×</output>
          {/* Always rendered, hidden when there is nothing to reset. Mounting
              and unmounting it changed the row's width on every drag, which
              shoved the rest of the footer about — on a screen somebody is
              sharing to a room. */}
          <button
            type="button"
            className="stage__reset"
            data-idle={audio.rate === DEFAULT_RATE || undefined}
            tabIndex={audio.rate === DEFAULT_RATE ? -1 : 0}
            aria-hidden={audio.rate === DEFAULT_RATE || undefined}
            onClick={() => audio.setRate(DEFAULT_RATE)}
          >
            Reset
          </button>
        </label>
      </footer>
    </div>
  )
}

/**
 * One level's tally, sized to be read from across a room.
 *
 * `live` marks the level the session is on. Both boxes stay on screen
 * either way: switching to Level 2 does not make the Level 1 count stop
 * mattering, and a box that vanished would read as a count reset.
 */
function ScoreBox({ level, asked, live }: { level: Level; asked: number; live: boolean }) {
  return (
    <div className="stage__scoreBox" data-live={live || undefined}>
      <span className="stage__scoreLabel">Level {level}</span>
      <strong className="stage__scoreValue">{asked}</strong>
      <span className="stage__scoreUnit">{asked === 1 ? 'word asked' : 'words asked'}</span>
    </div>
  )
}

/** One dot per word asked at this level, the last one lit. */
/**
 * Where the examiner's card is (EX-010).
 *
 * Two controls and one promise. The promise is the green line: this app's
 * whole proposition is that the examiner sees the word and the room does
 * not, so the stage states which of those is actually true right now rather
 * than leaving the examiner to assume it.
 *
 * The display picker is the belt to content protection's braces. An examiner
 * with two screens shares one of them; putting the card on the other means
 * the word is off the shared screen whatever the capture API does.
 */
function OverlayControl({ overlay }: { overlay: ReturnType<typeof useOverlay> }) {
  const { state, displays, toggle, moveTo } = overlay
  if (!state.open) return null

  const elsewhere = displays.filter((display) => !display.hasStage)

  return (
    <span className="stage__card">
      <span className="stage__cardState" data-protected={state.protected || undefined}>
        {state.protected ? 'Card hidden from the share' : 'Card is NOT hidden — do not share'}
      </span>

      <button type="button" className="stage__cardBtn" onClick={() => toggle()}>
        {state.visible ? 'Hide card' : 'Show card'} <kbd className="stage__kbd">H</kbd>
      </button>

      {elsewhere.length > 0 && (
        <button
          type="button"
          className="stage__cardBtn"
          onClick={() => {
            const target = elsewhere[0]
            if (target) moveTo(target.id)
          }}
        >
          Move to other screen
        </button>
      )}
    </span>
  )
}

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
  /** Records the word without speaking it. The reading round's only way. */
  onShown: () => void
  onNext: () => void
}

/**
 * One word's turn on the stage: the countdown, the orb, and the keys.
 *
 * Mounted fresh for each word, so the countdown is simply its initial state.
 */
function WordTurn({ word, speaking, onPlay, onShown, onNext }: WordTurnProps) {
  const reading = isReadingRound(word)
  // No countdown in the reading round: the countdown exists to warn a hall
  // that a sound is coming, and starting one here would have everybody
  // waiting for audio that never arrives.
  const [remaining, setRemaining] = useState(reading ? 0 : COUNTDOWN_FROM)

  // Held in a ref so the countdown does not restart every time one of these
  // is rebuilt -- a timer that resets on each render never reaches zero.
  const handlers = useRef({ onPlay, onShown, onNext })
  useEffect(() => {
    handlers.current = { onPlay, onShown, onNext }
  })

  // The word still has to be recorded as put to the student, and in this
  // round showing it is what putting it to them means. Without this the
  // session would record a round nobody was asked: `plays` would stay at
  // zero, `#release` would drop each word from `asked`, and the round would
  // never reach its count.
  const asked = useRef(false)
  useEffect(() => {
    if (!reading || asked.current) return
    asked.current = true
    handlers.current.onShown()
  }, [reading])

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
    // Nothing to replay in the reading round, and Space is easy to hit by
    // habit. Without this guard it would count a second "play" against a
    // word the student only ever read, which the summary reports as the
    // child having needed it again.
    if (reading) return
    // Cuts the countdown short. An examiner who presses play is ready now.
    setRemaining(0)
    handlers.current.onPlay()
  }, [reading])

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
      <p className="stage__instruction">
        {reading ? READING_INSTRUCTION : INSTRUCTION[word.level]}
      </p>

      {reading ? (
        // The transcription is the question. Large, because the student
        // reads it from across a hall, and `lang` so a screen reader does
        // not try to pronounce IPA as English.
        <p className="stage__phonetic" lang="en-fonipa">
          {word.phonetic}
        </p>
      ) : (
        <p className="stage__countdown" data-hidden={!counting || undefined}>
          Word will be played in <b>{Math.max(remaining, 1)}</b>
        </p>
      )}

      {!reading && (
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
      )}

      {!reading && (
        <p className="stage__hint">
          Press the circle or <kbd className="stage__kbd">Space</kbd> to hear it again ·{' '}
          {word.plays} {word.plays === 1 ? 'play' : 'plays'}
        </p>
      )}

      {word.level === 2 && word.plays > 0 && (
        <p className="stage__meaning">
          <em>Meaning</em> {word.meaning ?? 'No meaning was recorded for this word.'}
        </p>
      )}
    </main>
  )
}
