import type { Module } from '@extraschool/api-client'
import { Link, Navigate, useSearchParams } from 'react-router'

import { ModuleIcon } from '../evaluations/ModuleIcon'
import { parseModule } from '../evaluations/evaluationFilters'
import { MODULE_FACTS, MODULE_TITLE, moduleTone, useModuleCount } from '../evaluations/moduleFacts'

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
        <ModuleCard module="handwriting" />
        <ModuleCard module="drawing" />
      </div>
    </div>
  )
}

function ModuleCard({ module }: { module: Module }) {
  const contests = useModuleCount(module)
  const title = MODULE_TITLE[module]
  const facts = MODULE_FACTS[module]

  const total = contests.data?.meta?.total ?? null

  return (
    <Link to={`/evaluations/${module}`} className={`es-module ${moduleTone(module)}`}>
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
