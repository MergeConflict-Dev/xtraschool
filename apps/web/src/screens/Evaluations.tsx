import type { EvaluationOut, Module } from '@extraschool/api-client'
import { Button, Pager, toast } from '@extraschool/ui'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { EvaluationFilterBar } from '../evaluations/EvaluationFilterBar'
import { EvaluationTable } from '../evaluations/EvaluationTable'
import { EVALUATION_PAGE_SIZE, useEvaluationFilters } from '../evaluations/evaluationFilters'
import { ModuleIcon } from '../evaluations/ModuleIcon'
import { NewEvaluation } from '../evaluations/NewEvaluation'
import { useEvaluations, useSetPinned, useShortlist } from '../evaluations/useEvaluations'

const TITLE: Record<Module, string> = { handwriting: 'Handwriting', drawing: 'Drawing' }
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
 */
export function Evaluations({ module }: { module: Module }) {
  const { filters, setFilter, reset, isFiltered } = useEvaluationFilters(module)
  const evaluations = useEvaluations(filters)
  const shortlist = useShortlist()
  const setPinned = useSetPinned()
  const navigate = useNavigate()
  const { role } = useCurrentSession()
  const [creating, setCreating] = useState(false)
  // A courtesy: the API answers 403 to anybody this lets through.
  const mayCreate = role === 'admin' || role === 'organiser'

  const rows = evaluations.data?.data ?? []
  const total = evaluations.data?.meta?.total ?? 0
  // The shortlist is everyone's pinned and recent, across both modules; this
  // page shows its own module's.
  const pinnedOrRecent = (shortlist.data?.data ?? []).filter((e) => e.module === module)

  function open(evaluation: EvaluationOut) {
    // PT-004 is the list. The contest's own screens are PT-037 and after,
    // so opening one lands on a page that does not exist yet -- which the
    // router answers with Not found rather than a blank screen.
    void navigate(`/evaluations/${evaluation.id}`)
  }

  async function togglePin(evaluation: EvaluationOut) {
    try {
      await setPinned.mutateAsync({ evaluation, pinned: !evaluation.pinned })
    } catch (error) {
      toast.error(errorMessage(error, 'That pin could not be saved.'))
    }
  }

  return (
    <div className="es-page">
      <header className="es-hero es-hero--plain">
        <div className="es-hero__top">
          <span className="es-hero__icon">
            <ModuleIcon module={module} size={34} />
          </span>
          <div>
            <h1>{TITLE[module]}</h1>
            <p className="es-hero__lede">
              {TITLE[module]} contests ·{' '}
              <Link className="es-linkBtn" to={`/evaluations/${OTHER[module]}`}>
                Switch to {TITLE[OTHER[module]].toLowerCase()}
              </Link>
            </p>
          </div>
        </div>

        <div className="es-hero__bar">
          <p className="es-hero__note es-muted">
            Archived contests stay in the list and keep their results. They are out of the way, not
            gone.
          </p>
          {mayCreate && (
            <div className="es-hero__actions">
              <Button variant="primary" onClick={() => setCreating(true)}>
                New contest
              </Button>
            </div>
          )}
        </div>
      </header>

      {/* Pinned and recent, above the table. PT-003 added both; DESIGN.md
          3.3 does not mention them, and an organiser running three contests
          at once should not have to search for the one they were in. */}
      {pinnedOrRecent.length > 0 && !isFiltered && (
        <nav className="es-shortlist" aria-label="Pinned and recent">
          {pinnedOrRecent.map((evaluation) => (
            <button
              key={evaluation.id}
              type="button"
              className="es-shortlist__item"
              onClick={() => open(evaluation)}
            >
              <span className="es-shortlist__name">
                {evaluation.pinned && (
                  <span className="es-shortlist__star" aria-label="Pinned">
                    ★
                  </span>
                )}
                {evaluation.name}
              </span>
            </button>
          ))}
        </nav>
      )}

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
          <EvaluationTable
            evaluations={rows}
            onOpen={open}
            onTogglePin={(evaluation) => void togglePin(evaluation)}
            footer={
              evaluations.isPending || rows.length === 0 || total > EVALUATION_PAGE_SIZE
                ? null
                : `Showing ${rows.length.toLocaleString('en-IN')} of ${total.toLocaleString(
                    'en-IN',
                  )} ${total === 1 ? 'contest' : 'contests'}`
            }
            empty={
              evaluations.isPending ? (
                'Loading…'
              ) : isFiltered ? (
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

      <NewEvaluation module={module} open={creating} onClose={() => setCreating(false)} />
    </div>
  )
}
