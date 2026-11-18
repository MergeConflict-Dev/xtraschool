import type { EvaluationOut } from '@extraschool/api-client'
import { EvaluationIllustration, Pager, Pill, toast } from '@extraschool/ui'
import { useNavigate } from 'react-router'

import { errorMessage } from '../api/client'
import { EvaluationFilterBar } from '../evaluations/EvaluationFilterBar'
import { EvaluationTable, MODULE_LABEL } from '../evaluations/EvaluationTable'
import { EVALUATION_PAGE_SIZE, useEvaluationFilters } from '../evaluations/evaluationFilters'
import { useEvaluations, useSetPinned, useShortlist } from '../evaluations/useEvaluations'

/**
 * PT-004. Every contest this person may see.
 *
 * Read-only. There is no "New evaluation" button, because creating one is
 * not a name and a year -- PT-005's slide-over takes the student master,
 * the rubric and the access list, and its Create is what builds the folders
 * and the codes. A button here that made a bare contest would produce rows
 * that the rest of the module cannot use, and somebody would have to find
 * and delete them.
 */
export function Evaluations() {
  const { filters, setFilter, reset, isFiltered } = useEvaluationFilters()
  const evaluations = useEvaluations(filters)
  const shortlist = useShortlist()
  const setPinned = useSetPinned()
  const navigate = useNavigate()

  const rows = evaluations.data?.data ?? []
  const total = evaluations.data?.meta?.total ?? 0
  const pinnedOrRecent = shortlist.data?.data ?? []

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
            <EvaluationIllustration size={46} />
          </span>
          <div>
            <h1>Evaluation</h1>
            <p className="es-hero__lede">Handwriting and drawing contests</p>
          </div>
        </div>

        <div className="es-hero__bar">
          <p className="es-hero__note es-muted">
            Archived contests stay in the list and keep their results. They are out of the way, not
            gone.
          </p>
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
              <Pill>{MODULE_LABEL[evaluation.module] ?? evaluation.module}</Pill>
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
                'No contests yet, or none that you have been given access to.'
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
    </div>
  )
}
