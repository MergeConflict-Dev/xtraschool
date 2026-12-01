import type { Module } from '@extraschool/api-client'
import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useSearchParams } from 'react-router'

import { api } from '../api/client'
import { ModuleIcon } from '../evaluations/ModuleIcon'
import { parseModule } from '../evaluations/evaluationFilters'

/**
 * Between Modules and the contest list: handwriting or drawing.
 *
 * The two are run by different people at different times of year, on
 * different papers, and nobody works on both at once. So the choice is made
 * once, here, and each list after it is one module's -- /evaluations/drawing
 * and /evaluations/handwriting -- rather than one list with a Module filter
 * that everyone sets first.
 */
export function EvaluationModules() {
  const [params] = useSearchParams()

  // Links made before this screen existed carry the module as a filter
  // (/evaluations?module=drawing&year=2025). They still land on the list
  // they meant, with the rest of their filters.
  const old = parseModule(params.get('module'))
  if (old) {
    const rest = new URLSearchParams(params)
    rest.delete('module')
    const query = rest.toString()
    return <Navigate to={`/evaluations/${old}${query ? `?${query}` : ''}`} replace />
  }

  return (
    <div className="es-page">
      <header className="es-page__head">
        <h1>Evaluation</h1>
        <p className="es-page__lede">Choose handwriting or drawing.</p>
      </header>

      <div className="es-modules">
        <ModuleCard
          module="handwriting"
          title="Handwriting"
          facts={[
            { label: 'A submission', tags: ['One or more sheets'] },
            { label: 'Marked on', tags: ['The class paper'] },
          ]}
        />
        <ModuleCard
          module="drawing"
          title="Drawing"
          facts={[
            { label: 'A submission', tags: ['One sheet'] },
            { label: 'Marked on', tags: ['The class paper', 'Theme'] },
          ]}
        />
      </div>
    </div>
  )
}

function ModuleCard({
  module,
  title,
  facts,
}: {
  module: Module
  title: string
  facts: { label: string; tags: string[] }[]
}) {
  // Per reader, like the count on Modules: the API shows somebody only the
  // contests they hold a grant on.
  const contests = useQuery({
    queryKey: ['evaluations', { module, limit: 1, includeTotal: true }],
    queryFn: () => api.evaluation.listEvaluations({ module, limit: 1, includeTotal: true }),
    staleTime: 60_000,
  })

  const total = contests.data?.meta?.total ?? null

  return (
    <Link to={`/evaluations/${module}`} className="es-module es-module--evaluation">
      <span className="es-module__pattern es-module__pattern--icon">
        <ModuleIcon module={module} size={150} />
      </span>

      <div className="es-module__top">
        <span className="es-module__icon">
          <ModuleIcon module={module} size={30} />
        </span>
        <div className="es-module__naming">
          <span className="es-module__eyebrow">Evaluation</span>
          <h2>{title}</h2>
        </div>
        <span className="es-module__open" aria-hidden="true">
          Open <span className="es-module__arrow">→</span>
        </span>
      </div>

      <p className="es-module__count">
        {contests.isPending ? (
          <span className="es-skeleton" aria-label="Counting contests" />
        ) : contests.isError ? (
          <span className="es-module__unavailable">Count unavailable</span>
        ) : (
          <>
            <strong>{total === null ? '—' : total.toLocaleString('en-IN')}</strong>
            <span className="es-module__unit">{total === 1 ? 'contest' : 'contests'}</span>
          </>
        )}
      </p>

      <div className="es-module__facts">
        {facts.map((fact) => (
          <div key={fact.label}>
            <span className="es-module__label">{fact.label}</span>
            <span className="es-module__tags">
              {fact.tags.map((tag) => (
                <span key={tag} className="es-module__tag">
                  {tag}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </Link>
  )
}
