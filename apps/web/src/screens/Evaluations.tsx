import type { EvaluationOut, Module } from '@extraschool/api-client'
import { Pager, toast } from '@extraschool/ui'
import { useState } from 'react'
import { Link } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { EvaluationFilterBar } from '../evaluations/EvaluationFilterBar'
import { ContestCards } from '../evaluations/ContestCards'
import { EVALUATION_PAGE_SIZE, useEvaluationFilters } from '../evaluations/evaluationFilters'
import { ModuleIcon } from '../evaluations/ModuleIcon'
import {
  MODULE_FACTS,
  MODULE_TITLE as TITLE,
  moduleTone,
  useModuleCount,
} from '../evaluations/moduleFacts'
import { NewEvaluation } from '../evaluations/NewEvaluation'
import { useEvaluations, useSetPinned } from '../evaluations/useEvaluations'

const OTHER: Record<Module, Module> = { handwriting: 'drawing', drawing: 'handwriting' }

/**
 * PT-004. Every contest of one module this person may see -- handwriting or
 * drawing, chosen on the screen before this one (EvaluationModules).
 *
 * "New contest" (PT-005) asks for a name, a year and a module and then
 * opens the contest, whose page is where the student master goes in. It
 * was once going to take the master as well, in one drawer; the master's
 * preview needs the room of its own panel, and a contest page that holds
 * the upload is also where a corrected master is uploaded again.
 *
 * The head is the module's own card from the chooser, grown: its colour
 * (peach for drawing, mint for handwriting), how many contests, and what
 * one is. Under it each contest is a card of the same colour, pinned ones
 * first -- the star is the shortcut back to the contest you are running.
 */
export function Evaluations({ module }: { module: Module }) {
  const { filters, setFilter, reset, isFiltered } = useEvaluationFilters(module)
  const evaluations = useEvaluations(filters)
  const count = useModuleCount(module)
  const setPinned = useSetPinned()
  const { role } = useCurrentSession()
  const [creating, setCreating] = useState(false)
  // A courtesy: the API answers 403 to anybody this lets through.
  const mayCreate = role === 'admin' || role === 'organiser'

  const rows = evaluations.data?.data ?? []
  const total = evaluations.data?.meta?.total ?? 0
  // Unfiltered: the head says how many contests there are, not how many
  // match the search.
  const all = count.data?.meta?.total ?? null

  async function togglePin(evaluation: EvaluationOut) {
    try {
      await setPinned.mutateAsync({ evaluation, pinned: !evaluation.pinned })
    } catch (error) {
      toast.error(errorMessage(error, 'That pin could not be saved.'))
    }
  }

  return (
    <div className={module === 'drawing' ? 'es-page es-drawing' : 'es-page'}>
      <header className={`es-module ${moduleTone(module)} es-listHead`}>
        <span className="es-module__pattern es-module__pattern--icon" aria-hidden="true">
          <ModuleIcon module={module} size={170} />
        </span>

        <div className="es-module__top">
          <span className="es-module__icon">
            <ModuleIcon module={module} size={26} />
          </span>
          <div className="es-module__naming">
            <span className="es-module__eyebrow">Evaluation</span>
            <h1>{TITLE[module]}</h1>
          </div>
          <div className="es-listHead__actions">
            <Link className="es-listHead__switch" to={`/evaluations/${OTHER[module]}`}>
              Switch to {TITLE[OTHER[module]].toLowerCase()}
            </Link>
            {mayCreate && (
              <button type="button" className="es-listHead__new" onClick={() => setCreating(true)}>
                New contest <span aria-hidden="true">+</span>
              </button>
            )}
          </div>
        </div>

        <p className="es-module__count">
          {all === null ? (
            <span className="es-skeleton" aria-label="Counting contests" />
          ) : (
            <>
              <strong>{all.toLocaleString('en-IN')}</strong>
              <span className="es-module__unit">{all === 1 ? 'contest' : 'contests'}</span>
            </>
          )}
        </p>

        <div className="es-module__facts">
          {MODULE_FACTS[module].map((fact) => (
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
      </header>

      <section className="es-listBody" aria-label={`${TITLE[module]} contests`}>
        <EvaluationFilterBar
          filters={filters}
          setFilter={setFilter}
          reset={reset}
          isFiltered={isFiltered}
        />

        {evaluations.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(evaluations.error, 'The contests could not be loaded.')}{' '}
            <button type="button" className="es-linkBtn" onClick={() => void evaluations.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <>
            <ContestCards
              module={module}
              evaluations={rows}
              loading={evaluations.isPending}
              onTogglePin={(evaluation) => void togglePin(evaluation)}
              onNew={mayCreate && !isFiltered ? () => setCreating(true) : undefined}
              empty={
                isFiltered ? (
                  <span>
                    No contests match these filters.{' '}
                    <button type="button" className="es-linkBtn" onClick={reset}>
                      Clear them
                    </button>
                    .
                  </span>
                ) : (
                  // Two different facts, and this is the one that is true for
                  // a brand new account as well as a brand new platform: the
                  // API shows a person only the contests they hold a grant on.
                  `No ${module} contests yet, or none that you have been given access to.`
                )
              }
            />

            {total > EVALUATION_PAGE_SIZE && (
              <Pager
                page={filters.page}
                pageSize={EVALUATION_PAGE_SIZE}
                total={total}
                itemLabel="contests"
                onPageChange={(page) => setFilter({ page })}
              />
            )}
          </>
        )}
      </section>

      <NewEvaluation module={module} open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}
