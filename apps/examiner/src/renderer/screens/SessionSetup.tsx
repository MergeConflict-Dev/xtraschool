import { useId, useState } from 'react'

import { BeeIllustration, Button, Card, Select } from '@extraschool/ui'

import {
  CLASS_CHOICES,
  classChoiceLabel,
  DEFAULT_WORDS_PER_LEVEL,
  MAX_WORDS_PER_LEVEL,
  MIN_WORDS_PER_LEVEL,
} from '../../shared/exam'
import type {
  ClassChoice,
  Level,
  PoolCounts,
  Scope,
  SessionSetup as Setup,
} from '../../shared/exam'

/**
 * Session setup (EX-007), DESIGN.md 4.4.
 *
 * Laid out as `prototype/spellbee-examiner.html` lays it out: three cards
 * across -- the pool, the starting level, and what is about to happen -- and
 * a Ready bar underneath that restates the choice in a sentence before the
 * only button that matters. The prototype defines expected behaviour (see
 * the repo README); none of its code is ported.
 *
 * Class is a dropdown rather than chips. Twelve chips is a wall of boxes for
 * a value with one obvious answer, where scope has two and each needs a
 * line of explanation.
 *
 * The counts are the point of this screen. An examiner picking a class and
 * scope is deciding what pool a child is drawn from, and the one thing they
 * must not discover afterwards is that it was nearly empty. So the counts
 * follow the class, a scope with nothing in it cannot be chosen, and a level
 * with nothing in it cannot be started from.
 */

const SCOPES: { value: Scope; label: string }[] = [
  { value: 'state', label: 'State Level' },
  { value: 'national', label: 'National Level' },
]

/**
 * What each level is, which depends on the contest.
 *
 * The two first rounds are not the same round with different words. The
 * state one plays the word; the national one shows a transcription and
 * plays nothing. These lines were a fixed pair describing the state
 * contest, so choosing National promised a hall audio it would never hear.
 */
const LEVELS: Record<Scope, { value: Level; title: string; detail: string }[]> = {
  state: [
    {
      value: 1,
      title: 'Round 1',
      detail: 'Student hears the word only. Meaning stays on your overlay.',
    },
    {
      value: 2,
      title: 'Round 2',
      detail: 'Student hears the word and sees the meaning on screen.',
    },
  ],
  national: [
    {
      value: 1,
      title: 'Round 1',
      detail: 'Student reads the pronunciation on screen. Nothing is played.',
    },
    {
      value: 2,
      title: 'Round 2',
      detail: 'Student hears the word and sees the meaning on screen.',
    },
  ],
}

const SCOPE_LABEL: Record<Scope, string> = {
  national: 'National Level',
  state: 'State Level',
}

export interface SessionSetupProps {
  counts: PoolCounts | null
  classChoice: ClassChoice
  /** Reloads the counts, which follow the chosen classes. */
  onClassChange: (value: ClassChoice) => void
  /** Hands the choice to the pre-flight card (EX-017), which starts it. */
  onChosen: (setup: Setup) => void
  onBack: () => void
  /** Reopens the screen-share checklist, which is otherwise shown once. */
  onShowChecklist?: () => void
}

export function SessionSetup({
  counts,
  classChoice,
  onClassChange,
  onChosen,
  onBack,
  onShowChecklist,
}: SessionSetupProps) {
  const [scope, setScope] = useState<Scope>('state')
  const [startLevel, setStartLevel] = useState<Level>(1)
  const [wordsPerLevel, setWordsPerLevel] = useState<number>(DEFAULT_WORDS_PER_LEVEL)
  const perLevelId = useId()

  const clamp = (value: number) =>
    Math.min(
      Math.max(Math.round(value) || DEFAULT_WORDS_PER_LEVEL, MIN_WORDS_PER_LEVEL),
      MAX_WORDS_PER_LEVEL,
    )

  const available = counts?.[scope]
  const nothingAtAll = available !== undefined && available[1] === 0 && available[2] === 0
  // The route that reaches this: a level was picked while it had words, and
  // then the scope or class moved underneath it. Its own radio is disabled,
  // so it cannot be selected directly -- but it can be left selected.
  const chosenLevelEmpty = available !== undefined && available[startLevel] === 0

  return (
    <main className="shell__main">
      <div className="setup">
        <header className="setup__hero">
          <Hexagons />
          <span className="setup__hero-icon">
            <BeeIllustration size={52} />
          </span>
          <div>
            <span className="setup__eyebrow">Spell Bee · New session</span>
            <h1>Set up the call</h1>
            <p>
              One student per call. Ask as many words as you like in Round 1, then move to Round 2
              when ready. Words are random and never repeat in a session.
            </p>
          </div>
        </header>

        <div className="setup__grid">
          <Card>
            <h2 className="setup__step">
              <span className="setup__num">1</span> Who is on the call
            </h2>
            <Select
              label="Class"
              value={classChoice}
              onChange={(event) => onClassChange(event.target.value as ClassChoice)}
            >
              {/* Nine entries, not twelve: 9-12 hold the same words and are
                  offered together. See CLASS_CHOICES for what that costs in
                  the one round where they differ. */}
              {CLASS_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>

            <div className="setup__scope">
              <span className="setup__legend">Scope</span>
              <div className="setup__chips" role="radiogroup" aria-label="Scope">
                {SCOPES.map((option) => {
                  const pool = counts?.[option.value]
                  const empty = pool !== undefined && pool[1] === 0 && pool[2] === 0
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={scope === option.value}
                      // A scope with nothing in it is not a choice. Letting
                      // it be picked only to fail at Start is a decision
                      // taken twice.
                      disabled={empty}
                      className="setup__chip"
                      data-selected={scope === option.value || undefined}
                      onClick={() => setScope(option.value)}
                    >
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <p className="setup__counts">
              {available ? (
                <>
                  <strong>{available[1]}</strong> Round 1 words · <strong>{available[2]}</strong>{' '}
                  Round 2 words available
                </>
              ) : (
                'Counting…'
              )}
            </p>

            {nothingAtAll ? (
              <p className="setup__empty">
                No words for {classChoiceLabel(classChoice)} in this scope. Sync the word list, or
                pick another class — a word with no class set is never asked.
              </p>
            ) : (
              chosenLevelEmpty && (
                <p className="setup__empty">
                  There are no Round {startLevel} words in this scope. Start at the other round, or
                  pick a different scope.
                </p>
              )
            )}
          </Card>

          <Card>
            <h2 className="setup__step">
              <span className="setup__num">2</span> Start with
            </h2>
            {/* Each level is a card, and the card holds more than the radio
                for Round 1. The stepper cannot live *inside* the button --
                pressing minus would select the level as well -- so the
                border belongs to a wrapper and the two are siblings. The
                radios are still descendants of the radiogroup, which is
                what the role needs. */}
            <div className="setup__levels" role="radiogroup" aria-label="Start with">
              {LEVELS[scope].map((option) => {
                const remaining = available?.[option.value]
                return (
                  <div
                    key={option.value}
                    className="setup__levelCard"
                    data-selected={startLevel === option.value || undefined}
                    data-disabled={remaining === 0 || undefined}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={startLevel === option.value}
                      disabled={remaining === 0}
                      className="setup__level"
                      onClick={() => setStartLevel(option.value)}
                    >
                      <strong>{option.title}</strong>
                      <span>{option.detail}</span>
                      <span className="setup__level-count">
                        {remaining === undefined
                          ? '—'
                          : `${remaining} ${remaining === 1 ? 'word' : 'words'} for ${classChoiceLabel(classChoice)}`}
                      </span>
                    </button>

                    {/* Attached to Round 1 because it is Round 1's length.
                        Floating under both cards, it read as a setting for
                        whichever one you happened to be looking at. */}
                    {option.value === 1 && (
                      <div className="setup__perlevel">
                        <span className="setup__perlevel-text">
                          <label className="setup__perlevel-label" htmlFor={perLevelId}>
                            Words in Round 1
                          </label>
                          <span className="setup__perlevel-hint">
                            Round 2 starts by itself after this many.
                          </span>
                        </span>

                        <div className="setup__stepper">
                          <button
                            type="button"
                            aria-label="One word fewer"
                            disabled={wordsPerLevel <= MIN_WORDS_PER_LEVEL}
                            onClick={() => setWordsPerLevel((n) => clamp(n - 1))}
                          >
                            −
                          </button>
                          <input
                            id={perLevelId}
                            type="number"
                            inputMode="numeric"
                            min={MIN_WORDS_PER_LEVEL}
                            max={MAX_WORDS_PER_LEVEL}
                            value={wordsPerLevel}
                            onChange={(event) => {
                              // Not clamped per keystroke: typing "12" over
                              // "10" passes through "1", and a field that
                              // jumped to the minimum mid-edit cannot be
                              // typed into at all. Clamped on blur instead.
                              const next = Number(event.target.value)
                              setWordsPerLevel(Number.isNaN(next) ? DEFAULT_WORDS_PER_LEVEL : next)
                            }}
                            onBlur={() => setWordsPerLevel(clamp)}
                          />
                          <button
                            type="button"
                            aria-label="One word more"
                            disabled={wordsPerLevel >= MAX_WORDS_PER_LEVEL}
                            onClick={() => setWordsPerLevel((n) => clamp(n + 1))}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <p className="setup__hint">
              You can switch round any time during the call, and Round 2 runs until you end it.
            </p>
          </Card>

          <Card className="setup__how">
            <h2 className="setup__step">
              <span className="setup__num setup__num--quiet">i</span> How it works
            </h2>
            <ol className="setup__steps">
              <li>
                Share your screen on the call; the examiner card at the top right is hidden from the
                student.
              </li>
              <li>
                Press <kbd>Space</kbd> to play the word again. Every play is recorded.
              </li>
              <li>
                Press <kbd>N</kbd> for another random word.
              </li>
              <li>Press End Round 1 when you want to move to Round 2.</li>
              <li>End the session to see the summary.</li>
            </ol>
          </Card>
        </div>

        <Card className="setup__ready">
          <div>
            <h2>Ready?</h2>
            <p className="setup__ready-tags">
              <span className="setup__ready-tag">{classChoiceLabel(classChoice)}</span>
              <span className="setup__ready-tag">{SCOPE_LABEL[scope]} words</span>
              <span className="setup__ready-tag">Starting at Round {startLevel}</span>
            </p>
            {onShowChecklist && (
              <button type="button" className="setup__link" onClick={onShowChecklist}>
                Show the screen-share checklist
              </button>
            )}
          </div>
          <div className="setup__actions">
            <Button variant="secondary" size="lg" onClick={onBack}>
              Back
            </Button>
            <Button
              variant="primary"
              size="lg"
              className="setup__cta"
              disabled={nothingAtAll || chosenLevelEmpty}
              onClick={() => onChosen({ scope, startLevel, classChoice, wordsPerLevel })}
            >
              Start the call
            </Button>
          </div>
        </Card>
      </div>
    </main>
  )
}

/** Honeycomb, bled off the hero's top-right corner. */
function Hexagons() {
  return (
    <svg className="setup__pattern" viewBox="0 0 200 120" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <polygon points="60,4 84,18 84,46 60,60 36,46 36,18" />
        <polygon points="108,4 132,18 132,46 108,60 84,46 84,18" />
        <polygon points="132,46 156,60 156,88 132,102 108,88 108,60" />
        <polygon points="84,46 108,60 108,88 84,102 60,88 60,60" />
      </g>
    </svg>
  )
}
