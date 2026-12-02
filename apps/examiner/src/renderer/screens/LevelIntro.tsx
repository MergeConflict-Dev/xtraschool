import type { ReactNode } from 'react'

import { Button } from '@extraschool/ui'

import type { Level, Scope } from '../../shared/exam'

/**
 * What the student sees before a round starts.
 *
 * The competition deck opens each round with a slide of instructions, and
 * this is that slide. The copy is the deck's, not a paraphrase: a child who
 * practised from the booklet should meet the same words here.
 *
 * Built as a screen rather than as the slide images themselves. The deck is
 * one file per class, so images would mean twelve sets to keep in step, a
 * PowerPoint step in the build, and text that cannot re-wrap on whatever
 * projector the hall has. As markup it can also say how many words *this*
 * session will ask, and carry a worked example, neither of which a picture
 * of a fixed slide can.
 */

/**
 * The example is one invented word, the same in every round.
 *
 * Invented rather than drawn from the pool: a real word shown here is a
 * word the next child might be asked, and one of them would have seen the
 * answer on the instructions. BANANA is in no class's list.
 */
const EXAMPLE = {
  word: 'banana',
  phonetic: 'bəˈnɑːnə',
  meaning: 'a long curved fruit with yellow skin',
} as const

type IconName = 'eye' | 'muted' | 'keyboard' | 'speaker' | 'book' | 'tick'

/** Two paths at most each, so they stay legible at the size they are drawn. */
const ICON: Record<IconName, ReactNode> = {
  eye: (
    <>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2.25" />
    </>
  ),
  muted: (
    <>
      <path d="M7 3.5 4 6H2v4h2l3 2.5z" />
      <path d="m10.5 6.5 3 3m0-3-3 3" />
    </>
  ),
  keyboard: (
    <>
      <rect x="1.5" y="4.5" width="13" height="7" rx="1.5" />
      <path d="M4.5 9.5h7" />
    </>
  ),
  speaker: (
    <>
      <path d="M7 3.5 4 6H2v4h2l3 2.5z" />
      <path d="M10 6a3 3 0 0 1 0 4M12 4a6 6 0 0 1 0 8" />
    </>
  ),
  book: (
    <>
      <path d="M2.5 3.5h4a2 2 0 0 1 2 2v7a1.5 1.5 0 0 0-1.5-1.5h-4.5z" />
      <path d="M13.5 3.5h-4a2 2 0 0 0-2 2v7a1.5 1.5 0 0 1 1.5-1.5h4.5z" />
    </>
  ),
  tick: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="m5.75 8 1.5 1.75L10.25 6.5" />
    </>
  ),
}

/** One panel on the example side. */
type Block =
  | { label: string; kind: 'audio' }
  | { label: string; kind: 'phonetic' }
  | { label: string; kind: 'meaning' }
  | { label: string; kind: 'spell' }

interface Intro {
  round: string
  title: string
  lines: { icon: IconName; text: string }[]
  /** 'fixed' is exactly that many; 'minimum' is at least that many. */
  length: 'fixed' | 'minimum'
  example: Block[]
}

const AUDIO_ROUND_2: Omit<Intro, 'round'> = {
  title: 'Audio & Definition Spelling Round',
  lines: [
    { icon: 'speaker', text: 'The examiner will play the audio of each word.' },
    { icon: 'book', text: 'The meaning of the word will also be displayed on the screen.' },
    { icon: 'tick', text: 'Spell the word correctly.' },
  ],
  length: 'minimum',
  example: [
    { label: 'You hear', kind: 'audio' },
    { label: 'On screen', kind: 'meaning' },
    { label: 'You spell', kind: 'spell' },
  ],
}

/**
 * Keyed on contest and level, because the four rounds are four different
 * things. The national first round is not the state first round with other
 * words -- nothing is played, and the student reads a transcription.
 */
const INTRO: Record<Scope, Record<Level, Intro>> = {
  state: {
    1: {
      round: 'Round 1',
      title: 'Audio Spelling Round',
      lines: [
        { icon: 'speaker', text: 'The examiner will play the audio of each word.' },
        { icon: 'tick', text: 'Spell it correctly and say the meaning.' },
      ],
      length: 'fixed',
      example: [
        { label: 'You hear', kind: 'audio' },
        { label: 'You spell', kind: 'spell' },
      ],
    },
    2: { round: 'Round 2', ...AUDIO_ROUND_2 },
  },
  national: {
    1: {
      round: 'Round 1',
      title: 'Pronunciation Key Round',
      lines: [
        { icon: 'eye', text: 'The phonetic spelling of each word is shown on the screen.' },
        { icon: 'muted', text: 'Nothing is played aloud.' },
        { icon: 'keyboard', text: 'Read the pronunciation and spell the word.' },
      ],
      length: 'fixed',
      example: [
        { label: 'On screen', kind: 'phonetic' },
        { label: 'You spell', kind: 'spell' },
      ],
    },
    2: { round: 'Round 2', ...AUDIO_ROUND_2 },
  },
}

function Icon({ name }: { name: IconName }) {
  return (
    <span className="intro__icon" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {ICON[name]}
      </svg>
    </span>
  )
}

export interface LevelIntroProps {
  scope: Scope
  level: Level
  /** This session's Round 1 length, so the count on screen is the real one. */
  wordsPerLevel: number
  onStart: () => void
}

export function LevelIntro({ scope, level, wordsPerLevel, onStart }: LevelIntroProps) {
  const intro = INTRO[scope][level]
  const words = `${wordsPerLevel} ${wordsPerLevel === 1 ? 'word' : 'words'}`

  return (
    <main className="intro">
      <section className="intro__card">
        <div className="intro__left">
          <p className="intro__badges">
            <span className="intro__badge">{intro.round}</span>
            {/* The deck's two promises are different, and the difference
                  decides a contest: Round 1 is exactly ten words, Round 2
                  at least ten. A child told "10 words" and then asked an
                  eleventh has been told something untrue. */}
            <span className="intro__badge intro__badge--soft">
              {intro.length === 'minimum' ? `Minimum ${words}` : words}
            </span>
          </p>

          <h1 className="intro__title">{intro.title}</h1>

          <ul className="intro__lines">
            {intro.lines.map((line) => (
              <li key={line.text}>
                <Icon name={line.icon} />
                <span>{line.text}</span>
              </li>
            ))}
          </ul>

          <Button variant="primary" size="lg" className="intro__cta" onClick={onStart}>
            Begin {intro.round.toLowerCase()}
          </Button>
        </div>

        {/* One worked example, because the rounds differ in what appears on
              the screen and a sentence describing that is slower to read
              from the back of a hall than a picture of it. */}
        <aside className="intro__example" aria-label="Example">
          <p className="intro__exampleHeading">Example</p>

          {intro.example.map((block) => (
            <div key={block.label} className="intro__block">
              <p className="intro__blockLabel">{block.label}</p>

              {block.kind === 'audio' && (
                <p className="intro__audio">
                  <span className="intro__play" aria-hidden="true" />
                  <span className="intro__wave" aria-hidden="true">
                    {Array.from({ length: 14 }, (_, bar) => (
                      <i key={bar} />
                    ))}
                  </span>
                  <span className="es-sr-only">the word, spoken aloud</span>
                </p>
              )}

              {block.kind === 'phonetic' && (
                <p className="intro__blockPhonetic" lang="en-fonipa">
                  /{EXAMPLE.phonetic}/
                </p>
              )}

              {block.kind === 'meaning' && <p className="intro__blockText">{EXAMPLE.meaning}</p>}

              {/* A span styled as a field, not an input. On a stage screen
                    a real one invites somebody to type into an illustration,
                    and takes focus the Begin button wants. */}
              {block.kind === 'spell' && <p className="intro__blockSpell">{EXAMPLE.word}</p>}
            </div>
          ))}
        </aside>
      </section>
    </main>
  )
}
