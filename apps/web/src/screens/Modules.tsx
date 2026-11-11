import { Card, Pill } from '@extraschool/ui'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'

import { api } from '../api/client'

/**
 * DESIGN.md 3.2: two large cards, Evaluation and Spell Bee, with counts.
 *
 * The counts are the point of the screen — it is the first thing anyone
 * sees after signing in, and a card that says "Spell Bee" and nothing else
 * is a menu item, not a dashboard.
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
    <Link to="/spell-bee" className="es-module">
      <Card>
        <div className="es-module__body">
          <span className="es-module__icon" aria-hidden="true">
            🐝
          </span>
          <h2>Spell Bee</h2>
          <p className="es-module__count">
            {words.isPending ? (
              <span className="es-skeleton" aria-label="Counting words" />
            ) : words.isError ? (
              <span className="es-module__unavailable">Count unavailable</span>
            ) : (
              <>
                <strong>{total === null ? '—' : total.toLocaleString('en-IN')}</strong>{' '}
                {total === 1 ? 'word' : 'words'}
              </>
            )}
          </p>
          <p className="es-module__detail">Levels 1 and 2 · State and national</p>
        </div>
      </Card>
    </Link>
  )
}

/**
 * No evaluations API exists yet — `PT-003` builds it, in phase 4.
 *
 * So this card says so, and does not link anywhere. The alternative was a
 * card showing "0 evaluations", which is a different claim entirely: it
 * says the module works and is empty, and someone would go looking for the
 * button to create one.
 */
function EvaluationCard() {
  return (
    <div className="es-module es-module--soon" aria-disabled="true">
      <Card>
        <div className="es-module__body">
          <span className="es-module__icon" aria-hidden="true">
            🧙
          </span>
          <h2>
            Evaluation <Pill tone="neutral">Not yet built</Pill>
          </h2>
          <p className="es-module__count">
            <span className="es-module__unavailable">Handwriting and drawing</span>
          </p>
          <p className="es-module__detail">Arrives after the Spell Bee release.</p>
        </div>
      </Card>
    </div>
  )
}
