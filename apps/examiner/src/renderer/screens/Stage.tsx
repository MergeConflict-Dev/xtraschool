import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { ConfirmModal, toast } from '@extraschool/ui'

import {
  classChoiceLabel,
  type AskedWord,
  type Level,
  type SessionSummary,
  type SessionView,
} from '../../shared/exam'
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

/**
 * How long each of 3, 2, 1 stays on screen.
 *
 * Half a second, so the whole countdown is 1.5s rather than 3s. It still
 * counts all three: the numbers are what tell a hall that a sound is
 * coming, and two would read as a stumble. Three seconds of silence before
 * every word is a quarter of an hour across a long evening, and it is dead
 * time in front of a room -- long enough that examiners were pressing the
 * circle to cut it short, which is the countdown failing at its one job.
 */
const TICK_MS = 500

const SCOPE_LABEL = {
  national: 'National Level',
  state: 'State Level',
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
 * The second line, either side of the red words.
 *
 * Round 1 asks for the meaning as well as the spelling, and asks for it
 * from memory -- the meaning is on the examiner's card and never on the
 * child's screen, which is the whole difference between the two rounds. A
 * child told only to spell will spell and stop, so the line has to say it.
 *
 * That puts "spell it right" in the middle of round 1's line rather than
 * at the end of it, so the two halves are data here instead of one shared
 * literal. Every round still reads the same shape: what to do, with the
 * red words inside it.
 *
 * Both of round 1's demands are red, because both are things the child has
 * to do. Only "spell it right" was, which made the meaning read as a note
 * about the spelling rather than a second task -- and a child scanning the
 * line from across a hall sees the red words first.
 */
const TAIL: Record<Level, { before: string; after: ReactNode }> = {
  1: {
    before: '',
    after: (
      <>
        {' and '}
        <em>give the meaning</em>
      </>
    ),
  },
  2: { before: 'and then ', after: null },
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

/** The reading round spells and nothing more, like round 2's line. */
const READING_TAIL = TAIL[2]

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
  const [confirmingEnd, setConfirmingEnd] = useState(false)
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
          toast(`No Round ${result.value.level} words left for this scope.`, { tone: 'warning' })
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
        <Backdrop />

        <header className="stage__bar">
          {/* One pill, three cells. A dot per word asked used to sit beside
              it, sharing this row with the card control -- so a session an
              hour long grew fifty dots and pushed that button off the edge
              of the screen, at which point the examiner could no longer
              move their own card. The last cell already says the count. */}
          <span className="stage__pill">
            <span>Round {session.level}</span>
            {/* Which class this session is being run for. An examiner
                running class 5 after classes 9-12 has no other way to
                check they picked the right pool without ending the
                session, and the room sees it too -- a child sat down at
                the wrong round is the one mistake this screen can
                prevent. */}
            <span>{classChoiceLabel(session.classChoice)}</span>
            <span>{SCOPE_LABEL[session.scope]}</span>
            <span>Word {askedHere.length}</span>
          </span>
          {/* Both right-hand things share one group, because the card
              control appears only when something is wrong -- it is null
              while the card is hidden and alone on a single screen -- and
              an End Session that moved sideways depending on that would be
              a target changing place mid-session. */}
          <div className="stage__barEnd">
            <OverlayControl overlay={overlay} />
            {/* Moved out of the footer, away from Next Word. It ends the
                session outright and asks nothing first, so sitting it
                beside the button pressed once per word put the whole
                session one slip from over. Opposite corner, and red. */}
            <button
              type="button"
              className="stage__end"
              disabled={busy}
              onClick={() => setConfirmingEnd(true)}
            >
              <CloseIcon />
              End Session
            </button>
          </div>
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
              <span>No more Round {session.level} words for this scope</span>
            </h1>
            <p className="stage__notice">
              Switch to Round {other}, or end the session and see the summary.
            </p>
          </main>
        )}

        <div className="stage__band" aria-hidden="true" />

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
                {/* The shortcut, on the button it works. */}
                <kbd className="stagebtn__key">N</kbd>
              </button>
            )}

            {/* Only when Round 1 has run out of words, which is the one
                time it is not redundant.

                Round 1 is a fixed ten and `next()` crosses into Round 2 by
                itself on the tenth, so for a whole session this button sat
                in a hall offering to do what was about to happen anyway --
                beside Next Word, a click away from ending the round six
                words early by accident.

                It stays for the dry pool. When a class and scope hold fewer
                than ten Round 1 words, `#draw` sets `current` to null and
                the count never reaches ten, so nothing advances on its own:
                without this the round is a dead end with End Session the
                only way out, under a line of text offering Round 2. That is
                also why `advanceLevel` is still here at all.

                Gone rather than disabled: a greyed-out control in a hall is
                a question nobody can answer. */}
            {session.level === 1 && !current && (
              <button type="button" className="stagebtn" disabled={busy} onClick={advanceLevel}>
                End Round 1 · Start Round 2
              </button>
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

      {/* Ending is the one thing on this screen that cannot be taken back:
          the summary is written, the words are spent, and the child in
          front of the examiner is finished whether or not they were.
          Outside the frame so the backdrop does not sit over it.

          It counts up rather than asking "are you sure?" -- a question
          nobody can answer without the numbers it is standing in for. An
          examiner who meant Next Word sees a Round 2 count one short of
          what they expect and has the answer in front of them. */}
      <ConfirmModal
        open={confirmingEnd}
        onCancel={() => setConfirmingEnd(false)}
        onConfirm={() => {
          setConfirmingEnd(false)
          end()
        }}
        title="End this session?"
        message={
          <>
            <span>
              {classChoiceLabel(session.classChoice)} · {SCOPE_LABEL[session.scope]}. The summary is
              written and this student is done. Words already asked are not given back, and a
              session does not reopen.
            </span>
            <span className="stage__tally">
              <span>
                <b>{session.asked[1].length}</b> asked in Round 1
              </span>
              <span>
                <b>{session.asked[2].length}</b> asked in Round 2
              </span>
              <span>
                <b>{session.asked[1].length + session.asked[2].length}</b> in total
              </span>
            </span>
          </>
        }
        confirmLabel="End session"
        destructive
        loading={busy}
      />
    </div>
  )
}

/**
 * The artwork behind everything.
 *
 * Three separate images rather than the one lock-up, because that is how
 * the reference places them: the line and the script overlap, and the
 * tagline sits apart from both, low and to the right. All three stay put
 * for the whole session -- the tagline used to be pulled whenever the
 * meaning card appeared over it, which was necessary at the 0.12 opacity
 * it had and is not at 0.055.
 *
 * Decorative, so it is hidden from assistive technology and cannot take a
 * click meant for the circle.
 */
function Backdrop() {
  return (
    <div aria-hidden="true">
      <div className="stage__lines" />
      <img className="stage__mark stage__mark--line" src={markLine} alt="" />
      <img className="stage__mark stage__mark--script" src={markScript} alt="" />
      <img className="stage__mark stage__mark--tagline" src={markTagline} alt="" />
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
      <span className="stage__scoreLabel">Round {level}</span>
      <span className="stage__scoreTally">
        <strong className="stage__scoreValue">{asked}</strong>
        <span className="stage__scoreUnit">{asked === 1 ? 'word asked' : 'words asked'}</span>
      </span>
    </div>
  )
}

/**
 * Where the examiner's card is (EX-010).
 *
 * One warning and one control. The warning only appears when the card is
 * **not** hidden: this app's whole proposition is that the examiner sees
 * the word and the room does not, so the stage has to say when that is
 * untrue. It used to say so either way, and the reassuring half of it --
 * a green "Card hidden from the share" -- sat on a screen that is shared
 * to a hall and projected, telling the room about a window the room
 * cannot see. Silence is now the safe state; red still means stop.
 *
 * The display picker is the belt to content protection's braces. An examiner
 * with two screens shares one of them; putting the card on the other means
 * the word is off the shared screen whatever the capture API does.
 */
function OverlayControl({ overlay }: { overlay: ReturnType<typeof useOverlay> }) {
  const { state, displays, moveTo } = overlay
  if (!state.open) return null

  const elsewhere = displays.filter((display) => !display.hasStage)

  return (
    <span className="stage__card">
      {!state.protected && (
        <span className="stage__cardState">
          <EyeOffIcon />
          Card is NOT hidden — do not share
        </span>
      )}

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
    }, TICK_MS)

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
  const tail = reading ? READING_TAIL : TAIL[word.level]

  return (
    <main className="stage__centre">
      <h1 className="stage__instruction">
        <span>{reading ? READING_LEAD : LEAD_IN[word.level]}</span>
        <span>
          {tail.before}
          <em>spell it right</em>
          {tail.after}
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
        <div className="stage__orbWrap">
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
            {/* Three rings inside the glass, rippling outwards while the
                word is audible. Outside the circle they were three static
                hairlines that read as a dotted edge; in here they are the
                one thing on the stage that moves when a word plays, which
                is what the room is listening for. */}
            <span className="stage__ring stage__ring--1" aria-hidden="true" />
            <span className="stage__ring stage__ring--2" aria-hidden="true" />
            <span className="stage__ring stage__ring--3" aria-hidden="true" />

            {/* The count, and then nothing.

                The number used to sit on the line above in 20px text, where
                a hall could not read the one thing on screen that was
                actually changing. Five dots took the circle once it reached
                zero; the rings do that job now, and they do it only while a
                word is audible -- the dots sat there either way, which told
                the examiner nothing about whether anything was playing. */}
            {counting ? (
              <span className="stage__tick" aria-hidden="true">
                {Math.max(remaining, 1)}
              </span>
            ) : (
              <span className="stage__play" aria-hidden="true" />
            )}
          </button>
        </div>
      )}

      {/* "Press the circle or Space to hear it again", with a count of the
          plays so far, used to sit here. It was written for the examiner on
          a screen the examiner does not read -- this one faces the hall --
          and it put the number of times a child had needed the word on the
          wall in front of them. Space still replays, and the examiner's own
          card carries the count. */}

      {showsMeaning(word) && (
        <p className="stage__meaning">
          <em className="stage__meaningTag">Meaning</em>
          <span className="stage__meaningText">
            {word.meaning ?? 'No meaning was recorded for this word.'}
          </span>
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

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
      <path
        d="M3 3l10 10M13 3L3 13"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

function EyeOffIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      <path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z" />
      <path d="M4 4l16 16" />
    </svg>
  )
}
