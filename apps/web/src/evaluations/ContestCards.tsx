import type { EvaluationOut, Module } from '@extraschool/api-client'
import { Pill } from '@extraschool/ui'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { STATUS_LABEL, STATUS_TONE } from './EvaluationTable'
import { ModuleIcon } from './ModuleIcon'
import { moduleTone } from './moduleFacts'

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

/**
 * The cards take turns through these, so two contests side by side never
 * share a colour, and none matches the module's head (peach or mint).
 */
const CARD_TONES = ['sky', 'lilac', 'butter', 'rose'] as const

interface Props {
  module: Module
  evaluations: readonly EvaluationOut[]
  loading: boolean
  onTogglePin: (evaluation: EvaluationOut) => void
  /** Given, the grid ends with a dashed "New contest" card. */
  onNew?: (() => void) | undefined
  empty: ReactNode
}

/**
 * One card per contest, each in its own colour: its status, the year large
 * (contests are told apart by year more than by name), the name, when it
 * was added, and Open.
 *
 * Pinned contests come first on the page. The whole card opens the contest
 * -- the Open link is stretched over it -- and the star sits above that
 * link, so pinning never opens anything.
 */
export function ContestCards({ module, evaluations, loading, onTogglePin, onNew, empty }: Props) {
  if (loading) {
    return <p className="es-cards__empty es-muted">Loading…</p>
  }

  if (evaluations.length === 0 && !onNew) {
    return <p className="es-cards__empty es-muted">{empty}</p>
  }

  // Stable: within pinned and unpinned, the order the API gave.
  const ordered = [...evaluations].sort((a, b) => Number(b.pinned) - Number(a.pinned))

  return (
    <>
      {evaluations.length === 0 && <p className="es-cards__empty es-muted">{empty}</p>}
      <ul className="es-cards" aria-label="Contests">
        {ordered.map((evaluation, index) => (
          <li
            key={evaluation.id}
            className={`es-contestCard ${moduleTone(module)}`}
            data-tone={CARD_TONES[index % CARD_TONES.length]}
          >
            <span className="es-contestCard__pattern" aria-hidden="true">
              <ModuleIcon module={module} size={110} />
            </span>

            <div className="es-contestCard__top">
              <span className="es-contestCard__status">
                <Pill tone={STATUS_TONE[evaluation.status] ?? 'neutral'} dot>
                  {STATUS_LABEL[evaluation.status] ?? evaluation.status}
                </Pill>
              </span>
              <button
                type="button"
                className="es-pin es-contestCard__pin"
                aria-pressed={evaluation.pinned}
                aria-label={
                  evaluation.pinned ? `Unpin ${evaluation.name}` : `Pin ${evaluation.name}`
                }
                onClick={() => onTogglePin(evaluation)}
              >
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path
                    d="M8 1.6l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
                    fill={evaluation.pinned ? 'currentColor' : 'none'}
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>

            <p className="es-contestCard__year">{evaluation.year}</p>
            <h2 className="es-contestCard__name">{evaluation.name}</h2>

            <div className="es-contestCard__foot">
              <span className="es-contestCard__when">
                Added {WHEN.format(new Date(evaluation.created_at))}
              </span>
              <Link
                className="es-contestCard__open"
                to={`/evaluations/${evaluation.id}`}
                aria-label={`Open ${evaluation.name}`}
              >
                Open <span aria-hidden="true">→</span>
              </Link>
            </div>
          </li>
        ))}

        {onNew && (
          <li className="es-cards__new">
            <button type="button" className="es-cards__newBtn" onClick={onNew}>
              <span className="es-cards__plus" aria-hidden="true">
                +
              </span>
              New contest
            </button>
          </li>
        )}
      </ul>
    </>
  )
}
