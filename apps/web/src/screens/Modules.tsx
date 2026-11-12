import { BeeIllustration, EvaluationIllustration } from '@extraschool/ui'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'

import { api } from '../api/client'

/**
 * DESIGN.md 3.2: two large cards, Spell Bee and Evaluation, with counts.
 *
 * The counts are the point of the screen — it is the first thing anyone sees
 * after signing in, and a card that says "Spell Bee" and nothing else is a
 * menu item, not a dashboard.
 *
 * Each module owns a colour, and the two are deliberately unalike: one is a
 * live competition and the other has not been built. A reader should be able
 * to tell them apart from across the room, before reading a word of either.
 */
export function Modules() {
  const location = useLocation()
  const denied = (location.state as { deniedTo?: string } | null)?.deniedTo

  return (
    <div className="es-page">
      <header className="es-page__head">
        <h1>Modules</h1>
        <p className="es-page__lede">Choose what you are working on.</p>
      </header>

      {denied && (
        <p className="es-notice" role="alert">
          That page is for {denied} accounts.
        </p>
      )}

      <div className="es-modules">
        <SpellBeeCard />
        <EvaluationCard />
      </div>
    </div>
  )
}

function SpellBeeCard() {
  // include_total costs the API a second query, which is why it is opt-in
  // (SH-012). A count is the whole reason this card exists, so it is worth
  // one here and nowhere else on the screen.
  const words = useQuery({
    queryKey: ['words', { limit: 1, includeTotal: true }],
    queryFn: () => api.spellbee.listWords({ limit: 1, includeTotal: true }),
    staleTime: 60_000,
  })

  const total = words.data?.meta?.total ?? null

  return (
    <Link to="/spell-bee" className="es-module es-module--bee">
      <Hexagons />

      <div className="es-module__top">
        <span className="es-module__icon">
          <BeeIllustration size={44} />
        </span>
        <div className="es-module__naming">
          <span className="es-module__eyebrow">Competition</span>
          <h2>Spell Bee</h2>
        </div>
        {/* A span, not a button or a second link. The whole card is already
            the link; nesting a control inside it gives a keyboard user two
            stops for one destination, and a screen reader two names for it. */}
        <span className="es-module__open" aria-hidden="true">
          Open <span className="es-module__arrow">→</span>
        </span>
      </div>

      <p className="es-module__count">
        {words.isPending ? (
          <span className="es-skeleton" aria-label="Counting words" />
        ) : words.isError ? (
          <span className="es-module__unavailable">Count unavailable</span>
        ) : (
          <>
            <strong>{total === null ? '—' : total.toLocaleString('en-IN')}</strong>
            <span className="es-module__unit">{total === 1 ? 'word' : 'words'}</span>
          </>
        )}
      </p>

      <div className="es-module__facts">
        <div>
          <span className="es-module__label">Levels</span>
          <span className="es-module__tags">
            <span className="es-module__tag">Level 1</span>
            <span className="es-module__tag">Level 2</span>
          </span>
        </div>
        <div>
          <span className="es-module__label">Rounds</span>
          <span className="es-module__tags">
            <span className="es-module__tag">State</span>
            <span className="es-module__tag">National</span>
          </span>
        </div>
      </div>
    </Link>
  )
}

/**
 * No evaluations API exists yet — `PT-003` builds it, in phase 4.
 *
 * So this card says so, and does not link anywhere. The alternative was a
 * card showing "0 evaluations", which is a different claim entirely: it says
 * the module works and is empty, and someone would go looking for the button
 * to create one.
 */
function EvaluationCard() {
  return (
    <div className="es-module es-module--evaluation es-module--soon">
      <Waves />

      <div className="es-module__top">
        <span className="es-module__icon">
          <EvaluationIllustration size={44} />
        </span>
        <div className="es-module__naming">
          <span className="es-module__eyebrow">Assessment</span>
          <h2>Evaluation</h2>
        </div>
      </div>

      <p className="es-module__badge">
        <ClockIcon />
        Not yet built
      </p>

      <p className="es-module__headline">Handwriting and drawing</p>

      <div className="es-module__facts">
        <p className="es-module__detail">
          <span className="es-module__arrow" aria-hidden="true">
            →
          </span>{' '}
          Arrives after the Spell Bee release.
        </p>
      </div>
    </div>
  )
}

/**
 * Decoration, and the only reason it is inline rather than a background
 * image: the pattern has to inherit the card's ink so a colour change does
 * not leave a stencil of the old one behind.
 */
function Hexagons() {
  return (
    <svg className="es-module__pattern" viewBox="0 0 160 120" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <polygon points="60,4 84,18 84,46 60,60 36,46 36,18" />
        <polygon points="108,4 132,18 132,46 108,60 84,46 84,18" />
        <polygon points="132,46 156,60 156,88 132,102 108,88 108,60" />
      </g>
    </svg>
  )
}

function Waves() {
  return (
    <svg className="es-module__pattern" viewBox="0 0 160 120" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M4 26c18-16 38-16 56 0s38 16 56 0" />
        <path d="M4 50c18-16 38-16 56 0s38 16 56 0" />
        <circle cx="132" cy="78" r="22" />
        <path d="M112 16l24 24M136 16l-24 24" />
      </g>
    </svg>
  )
}

/** A line icon, per the guide: 16px, currentColor, 2px round strokes. */
function ClockIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}
