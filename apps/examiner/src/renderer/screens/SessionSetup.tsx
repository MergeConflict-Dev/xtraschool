import { useState } from 'react'

import { Button, Card } from '@extraschool/ui'

import type { Level, PoolCounts, Scope, SessionView } from '../../shared/exam'

/**
 * Session setup (EX-007), DESIGN.md 4.4.
 *
 * Scope chips with the counts for each level, start-level cards, the "how it
 * works" list, and the button that opens the stage.
 *
 * The counts are the point of this screen. An examiner picking a scope is
 * deciding what pool a child will be drawn from, and the one thing they must
 * not discover afterwards is that it was nearly empty. So every chip carries
 * its own numbers, a scope with nothing in it cannot be chosen, and a level
 * with nothing in it cannot be started from.
 */

const SCOPES: { value: Scope; label: string; hint: string }[] = [
  { value: 'both', label: 'National + State', hint: 'Every word on this computer' },
  { value: 'national', label: 'National', hint: 'National words and shared ones' },
  { value: 'state', label: 'State', hint: 'State words and shared ones' },
]

const LEVELS: { value: Level; title: string; detail: string }[] = [
  {
    value: 1,
    title: 'Level 1 — audio only',
    detail: 'The student hears the word and spells it. Nothing is shown on screen.',
  },
  {
    value: 2,
    title: 'Level 2 — audio and meaning',
    detail: 'The meaning appears after the word has played, as a clue.',
  },
]

export interface SessionSetupProps {
  counts: PoolCounts | null
  onStarted: (session: SessionView) => void
  onBack: () => void
}

export function SessionSetup({ counts, onStarted, onBack }: SessionSetupProps) {
  const [scope, setScope] = useState<Scope>('both')
  const [startLevel, setStartLevel] = useState<Level>(1)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const available = counts?.[scope]
  const chosenLevelEmpty = available !== undefined && available[startLevel] === 0

  const start = async () => {
    setBusy(true)
    setError(null)
    const result = await window.examiner.startSession({ scope, startLevel })
    setBusy(false)

    if (result.ok) onStarted(result.value)
    else setError(result.error.message)
  }

  return (
    <main className="shell__main">
      <Card title="Set up the session" subtitle="Choose the pool, then the level to begin at">
        {error && <p className="shell__error">{error}</p>}

        <fieldset className="setup__group">
          <legend className="setup__legend">Scope</legend>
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
                  // A scope with nothing in it is not a choice. Letting it be
                  // picked only to fail at Start is a decision taken twice.
                  disabled={empty}
                  className="setup__chip"
                  data-selected={scope === option.value || undefined}
                  onClick={() => setScope(option.value)}
                >
                  <strong>{option.label}</strong>
                  <span className="setup__chip-hint">{option.hint}</span>
                  <span className="setup__chip-counts">
                    {pool ? `L1 ${pool[1]} · L2 ${pool[2]}` : '—'}
                  </span>
                </button>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="setup__group">
          <legend className="setup__legend">Start with</legend>
          <div className="setup__levels" role="radiogroup" aria-label="Start with">
            {LEVELS.map((option) => {
              const remaining = available?.[option.value]
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={startLevel === option.value}
                  disabled={remaining === 0}
                  className="setup__level"
                  data-selected={startLevel === option.value || undefined}
                  onClick={() => setStartLevel(option.value)}
                >
                  <strong>{option.title}</strong>
                  <span>{option.detail}</span>
                  <span className="setup__level-count">
                    {remaining === undefined
                      ? '—'
                      : `${remaining} ${remaining === 1 ? 'word' : 'words'} in this scope`}
                  </span>
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="setup__how">
          <h3>How it works</h3>
          <ol>
            <li>Three, two, one — then the word plays by itself.</li>
            <li>
              Press <kbd>Space</kbd> to play it again. The number of plays is recorded.
            </li>
            <li>
              Press <kbd>N</kbd> for the next word. A word you move past before it plays is not
              counted as asked.
            </li>
            <li>End Level 1 moves to Level 2 with the same scope; End session finishes.</li>
          </ol>
        </div>

        <div className="setup__actions">
          <Button variant="secondary" onClick={onBack}>
            ← Word list
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={chosenLevelEmpty}
            onClick={() => void start()}
          >
            Start the session
          </Button>
        </div>

        {chosenLevelEmpty && (
          <p className="shell__muted">
            There are no Level {startLevel} words in this scope. Choose another level or scope, or
            sync to fetch more.
          </p>
        )}
      </Card>
    </main>
  )
}
