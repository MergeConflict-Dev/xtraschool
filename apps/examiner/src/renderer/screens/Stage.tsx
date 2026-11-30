import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { toast } from '@extraschool/ui'

import type { AskedWord, Level, SessionSummary, SessionView } from '../../shared/exam'
import { DEFAULT_VOICE, SELECTABLE_VOICES, VOICE_LABEL, type Voice } from '../../shared/voice'
import { useOverlay } from '../hooks/useOverlay'
import { DEFAULT_RATE, MAX_RATE, MIN_RATE, useWordAudio } from '../hooks/useWordAudio'
import markLine from '../../assets/wiz-line-top.png'
import markScript from '../../assets/wiz-script-bee.png'
import markTagline from '../../assets/wiz-tagline.png'

/**
 * What the student sees (DESIGN.md 4.5).
 *
 * The word itself is never on this screen. At Level 1 the student hears it
 * and nothing else; at Level 2 the meaning appears once it has been played.
 * The examiner reads the word from their own window, which EX-010 adds with
 * content protection so it stays off the shared screen.
 *
 * **Laid out against a fixed 1600x900 frame**, letterboxed into whatever
 * window the app is in -- see stage.css. The screen is shared to a room and
 * often projected, and a control that lands somewhere different on the
 * examiner's laptop than on the projector is a control nobody can be
 * talked through over a phone.
 */

const COUNTDOWN_FROM = 3

const SCOPE_LABEL = {
  national: 'National',
  state: 'State',
} as const

/**
 * The heading, in two lines.
 *
 * Only the first line differs by level, and the second carries the red
 * words. Kept as data rather than two blocks of JSX so the shared half
 * cannot drift between them.
 */
const LEAD_IN: Record<Level, string> = {
  1: 'Listen carefully,',
  2: 'Listen, read the meaning,',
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

/**
 * The national reading round's first line.
 *
 * Shaped like the other two so every round's heading reads the same way --
 * what to do, then the red "spell it right". It used to be one long line in
 * a different rhythm, which made the one round that already behaves
 * differently look like a different screen as well.
 */
const READING_LEAD = 'Read the pronunciation,'

/**
 * Whether the meaning card is on screen.
 *
 * Level 2 only, and only once the word has been played -- showing it before
 * would hand the student a clue they are meant to earn by listening.
 */
function showsMeaning(word: AskedWord | null): boolean {
  return word !== null && word.level === 2 && word.plays > 0
}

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

  /*
   * The next word is fetched while this one is being spelled, so the orb
   * never waits on the disk with a room watching.
   *
   * Never in the reading round, which has no audio at all. Preloading one
   * of those words had main look for a recording, fail to find one, and
   * synthesise the whole word with Piper -- for a round that never plays a
   * sound. It also put "no Indian recording for this word" on the
   * examiner's card, about a voice that was never going to speak.
   */
  useEffect(() => {
    const upcoming = session.asked[session.level]
    const last = upcoming[upcoming.length - 1]
    if (last && !isReadingRound(last)) audio.preload(last.wordId)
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
      <div className="stage__frame">
        <Backdrop showTagline={!showsMeaning(current)} />

        <header className="stage__bar">
          <span className="stage__chip stage__chip--level">Level {session.level}</span>
          <span className="stage__chip">{SCOPE_LABEL[session.scope]}</span>
          <span className="stage__chip">Word {askedHere.length}</span>
          <Dots words={askedHere} currentSeq={current?.seq ?? null} />
          <OverlayControl overlay={overlay} />
        </header>

        {current ? (
          <WordTurn
            /*
             * Remounting per word is what resets the countdown. The
             * alternative is an effect that reaches in to reset it, which is
             * the same thing with more moving parts.
             *
             * **Not `seq` alone.** A word moved past before it was ever
             * played gives its number back -- `#release` decrements `#seq`
             * so that it keeps meaning "the nth word actually asked" -- and
             * the word drawn next therefore carries the same one. Keyed on
             * `seq`, pressing Next during the countdown left the turn
             * mounted and the clock running, so the new word was spoken
             * part way through a count that belonged to the last one.
             *
             * `level` is in the key because a word released back to the
             * pool can be drawn again at the other level, which is a new
             * turn wearing the same id.
             */
            key={`${current.level}:${current.seq}:${current.wordId}`}
            word={current}
            speaking={audio.speaking}
            voice={voice}
            onVoice={(option) => {
              setVoice(option)
              // Persisted in main, so the choice survives the next student
              // and the next launch.
              void window.examiner.setVoice(option)
            }}
            onPlay={play}
            onShown={markAsked}
            onNext={next}
          />
        ) : (
          <main className="stage__centre">
            {/* One line, not two: this is a sentence an examiner reads, and
                splitting it the way the headings split would break it in a
                place the grammar does not. */}
            <h1 className="stage__instruction">
              <span>No more Level {session.level} words for this scope</span>
            </h1>
            <p className="stage__notice">
              Switch to Level {other}, or end the session and see the summary.
            </p>
          </main>
        )}

        <footer className="stage__foot">
          {/* The running totals, as a scoreboard rather than a sentence. An
              examiner glancing up mid-session cannot read 13px grey, and it
              is the one number they are tracking. Both levels are always
              shown, because the question is usually "how many altogether". */}
          <div className="stage__score">
            <ScoreBox level={1} asked={session.asked[1].length} live={session.level === 1} />
            <ScoreBox level={2} asked={session.asked[2].length} live={session.level === 2} />
          </div>

          <div className="stage__controls">
            {current && (
              <button
                type="button"
                className="stagebtn stagebtn--primary"
                disabled={busy}
                onClick={next}
              >
                Next Word
                <span className="stagebtn__go" aria-hidden="true">
                  <ChevronIcon />
                </span>
              </button>
            )}

            {/* Only while there is a level left to go to. This offered "Back
                to Level 1" on Level 2 and a session could return to a round
                it had already finished -- not something to be one click away
                in front of a room, by accident or otherwise.

                Gone rather than disabled: a greyed-out control in a hall is
                a question nobody can answer, and the only thing left to do
                on Level 2 is end the session, the button beside it. */}
            {session.level === 1 && (
              <button type="button" className="stagebtn" disabled={busy} onClick={advanceLevel}>
                <TrophyIcon />
                <span className="stagebtn__lines">
                  <span>End Level 1</span>
                  <span>Start Level 2</span>
                </span>
              </button>
            )}

            <button type="button" className="stagebtn" disabled={busy} onClick={end}>
              <ExitIcon />
              End Session
            </button>
          </div>

          {/* Speed. A child who missed a word usually wants it slower rather
              than said by somebody else, so this stays the control nearest
              to hand. */}
          <label className="stage__speed">
            <GaugeIcon />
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
            {/* Always rendered, hidden when there is nothing to reset.
                Mounting and unmounting it changed the row's width on every
                drag, which shoved the rest of the footer about — on a screen
                somebody is sharing to a room. */}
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
    </div>
  )
}

/**
 * The artwork behind everything.
 *
 * Three separate images rather than the one lock-up, because the tagline
 * comes and goes: the meaning card stands exactly where it sits, and the
 * two overlapping would make both unreadable. So it shows on Level 1
 * throughout, and on Level 2 only until the word has been played --
 * `showsMeaning` is the single answer both this and the card read, so they
 * cannot disagree about who owns that strip of the screen.
 *
 * Decorative, so it is hidden from assistive technology and cannot take a
 * click meant for the circle.
 */
function Backdrop({ showTagline }: { showTagline: boolean }) {
  return (
    <div aria-hidden="true">
      <img className="stage__mark stage__mark--line" src={markLine} alt="" />
      <img className="stage__mark stage__mark--script" src={markScript} alt="" />
      {showTagline && <img className="stage__mark stage__mark--tagline" src={markTagline} alt="" />}

      <span className="stage__glow" />

      {/* Drawn rather than an image so it stays crisp at any window size and
          costs nothing to ship. preserveAspectRatio="none" is what lets it
          stretch to the full width without the curve going flat. */}
      <svg
        className="stage__wave"
        viewBox="0 0 1600 150"
        preserveAspectRatio="none"
        focusable="false"
      >
        <path fill="#F7B500" d="M0 30 C 420 0, 1180 62, 1600 18 L1600 150 L0 150 Z" />
        <path fill="#2A6FE0" d="M0 40 C 420 10, 1180 72, 1600 28 L1600 150 L0 150 Z" />
        <path fill="#1D58C9" d="M0 86 C 420 60, 1180 120, 1600 80 L1600 150 L0 150 Z" />
      </svg>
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
      <span className="stage__scoreLabel">
        <StarIcon />
        Level {level}
      </span>
      <strong className="stage__scoreValue">{asked}</strong>
      <span className="stage__scoreUnit">{asked === 1 ? 'word asked' : 'words asked'}</span>
    </div>
  )
}

/**
 * Where the examiner's card is (EX-010).
 *
 * Two controls and one promise. The promise is the green pill: this app's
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
        <EyeOffIcon />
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
  voice: Voice
  onVoice: (voice: Voice) => void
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
function WordTurn({ word, speaking, voice, onVoice, onPlay, onShown, onNext }: WordTurnProps) {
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
      <h1 className="stage__instruction">
        <span>{reading ? READING_LEAD : LEAD_IN[word.level]}</span>
        <span>
          and then <em>spell it right</em>
        </span>
      </h1>

      {reading ? (
        // The transcription is the question. Large, because the student
        // reads it from across a hall, and `lang` so a screen reader does
        // not try to pronounce IPA as English.
        <p className="stage__phonetic" lang="en-fonipa">
          {word.phonetic}
        </p>
      ) : (
        <p className="stage__countdown" data-hidden={!counting || undefined}>
          Word will be played in
        </p>
      )}

      {!reading && (
        <button
          type="button"
          className="stage__orb"
          data-speaking={speaking || undefined}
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
          {/* The count takes the circle while it runs, and the dots come
              back for the word itself. The number used to sit in the line
              above, in 20px text, where a hall could not read the one thing
              on screen that was actually changing -- and the circle it
              refers to was the biggest, emptiest object on the stage. */}
          {counting ? (
            <span className="stage__tick" aria-hidden="true">
              {Math.max(remaining, 1)}
            </span>
          ) : (
            <span className="stage__bars" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          )}
        </button>
      )}

      {!reading && (
        <p className="stage__hint">
          <span>
            Press the circle or <kbd className="stage__kbd">Space</kbd> to hear it again
          </span>
          <span className="stage__plays">
            {word.plays} {word.plays === 1 ? 'play' : 'plays'}
          </span>
        </p>
      )}

      {showsMeaning(word) && (
        <p className="stage__meaning">
          <em className="stage__meaningTag">Meaning</em>
          {word.meaning ?? 'No meaning was recorded for this word.'}
        </p>
      )}

      {/* Only the Indian voice is offered now, so the chooser is not drawn
          at all -- a radio group of one is a control that asks a question
          with one answer, in front of a room. Offering both again is adding
          British back to SELECTABLE_VOICES; this comes back by itself. */}
      {SELECTABLE_VOICES.length > 1 && (
        <div className="stage__voice" role="radiogroup" aria-label="Voice">
          <span>Voice</span>
          {SELECTABLE_VOICES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={voice === option}
              data-selected={voice === option || undefined}
              onClick={() => onVoice(option)}
            >
              {VOICE_LABEL[option]}
            </button>
          ))}
        </div>
      )}
    </main>
  )
}

/* --------------------------------------------------------------- icons */

function ChevronIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" focusable="false">
      <path
        d="M9 5l7 7-7 7"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function TrophyIcon() {
  return (
    <svg className="stagebtn__icon" width="26" height="26" viewBox="0 0 24 24" focusable="false">
      <path
        d="M7 4h10v5a5 5 0 0 1-10 0V4Z"
        fill="#FFC21A"
        stroke="#E09A00"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3"
        stroke="#E09A00"
        strokeWidth="1.6"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M10 14h4v3h-4zM8 20h8"
        stroke="#E09A00"
        strokeWidth="1.8"
        fill="#FFC21A"
        strokeLinecap="round"
      />
    </svg>
  )
}

function ExitIcon() {
  return (
    <svg
      className="stagebtn__icon"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
    >
      <path
        d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M10 8l4 4-4 4M14 12H3"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GaugeIcon() {
  return (
    <svg
      className="stagebtn__icon"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
    >
      <path
        d="M4 17a9 9 0 1 1 16 0"
        stroke="#2A6FE0"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
      <path d="M12 14l4-4" stroke="#1F3A7A" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

function StarIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" focusable="false">
      <path
        d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z"
        fill="#FFC21A"
      />
    </svg>
  )
}

function EyeOffIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" focusable="false">
      <path
        d="M3 3l18 18M10.6 10.7a2 2 0 0 0 2.8 2.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M6.5 6.6C4.6 7.9 3.2 9.8 2.5 12c1.4 4 5.2 6.5 9.5 6.5 1.6 0 3.1-.35 4.4-1M12 5.5c4.3 0 8.1 2.5 9.5 6.5-.5 1.5-1.4 2.9-2.5 4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  )
}
