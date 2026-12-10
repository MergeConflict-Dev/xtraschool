import { Button, Card, EVALUATION_PHASES, StepStrip } from '@extraschool/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { Bundles } from '../evaluations/Bundles'
import { contestStepPath, contestSteps } from '../evaluations/contestSteps'
import { EntryDetail } from '../evaluations/EntryDetail'
import { EntryGrid, type Opened } from '../evaluations/EntryGrid'
import { ENTRIES_KEY, isActive, useBatches } from '../evaluations/useBatches'
import { KINDS, useEntries, useEntryCounts, useEntryFilters } from '../evaluations/useEntries'
import { useEvaluation } from '../evaluations/useEvaluations'
import { MAX_FILES, summary, useSendBundles } from '../evaluations/useSendBundles'

const N = new Intl.NumberFormat('en-IN')

/**
 * PT-012 and PT-014. Scanned bundles in; the entries they made out.
 *
 * One PDF per bundle, as the scanner makes it, up to a hundred chosen at
 * once (useSendBundles says why, and what it skips). Its page order is the scan
 * order, which is what lets an uncoded handwriting sheet join the student
 * whose labelled sheet came before it (ADR 0011). The page says so where
 * the file is chosen, because the rule depends on the operator keeping each
 * child's sheets together with the labelled one on top.
 *
 * Below the upload, two views: the entries as tiles (the default, and what
 * a person works through) and the bundles as uploaded (what was read off
 * each file, for checking an upload went through).
 */
export function EvaluationEntries() {
  const { evaluationId = '' } = useParams()
  const navigate = useNavigate()
  const { role } = useCurrentSession()
  const evaluation = useEvaluation(evaluationId)
  const batches = useBatches(evaluationId)
  const bundles = useSendBundles(evaluationId)
  const { sending, outcome, refusal } = bundles
  const [opened, setOpened] = useState<Opened | null>(null)
  const [over, setOver] = useState(false)
  const { filters, setFilter } = useEntryFilters()
  const reading = (batches.data?.data ?? []).some(isActive)
  const tiles = useEntries(evaluationId, filters, reading)
  const counts = useEntryCounts(evaluationId, reading)

  // The last chunk is read between two polls, so when the reading stops the
  // tiles are refetched once more -- otherwise they end a chunk short.
  const queryClient = useQueryClient()
  const wasReading = useRef(false)
  useEffect(() => {
    if (wasReading.current && !reading) {
      void queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
    }
    wasReading.current = reading
  }, [reading, evaluationId, queryClient])

  const contest = evaluation.data?.data
  const mayUpload =
    (role === 'admin' || role === 'organiser' || role === 'evaluator') && contest?.status === 'open'
  const handwriting = contest?.module === 'handwriting'

  if (evaluation.isError) {
    const gone = ['not_found', 'forbidden'].includes(errorCode(evaluation.error) ?? '')
    return (
      <div className="es-page">
        <p className="es-notice" role="alert">
          {gone
            ? 'That contest does not exist, or you have not been given access to it.'
            : errorMessage(evaluation.error, 'The contest could not be loaded.')}{' '}
          <Link className="es-linkBtn" to="/evaluations">
            Back to the list
          </Link>
        </p>
      </div>
    )
  }

  const rows = batches.data?.data ?? []
  const pagesOf = new Map<string, number>(
    rows.flatMap((batch): [string, number][] => (batch.pages ? [[batch.id, batch.pages]] : [])),
  )
  const kindCounts = counts.data?.data
  const allEntries = kindCounts ? KINDS.reduce((sum, kind) => sum + kindCounts[kind], 0) : undefined

  return (
    <div className="es-page es-contest" data-module={contest?.module}>
      <header className="es-hero es-hero--plain">
        <div className="es-hero__top">
          <div>
            <h1>Entries</h1>
            <p className="es-hero__lede">
              {contest && (
                <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
                  {contest.name}
                </Link>
              )}{' '}
              · Upload the scanner&apos;s PDF, then check what it made.
            </p>
          </div>
        </div>
      </header>

      <StepStrip
        label="Steps of this contest"
        phases={EVALUATION_PHASES}
        steps={contestSteps('Entries')}
        onStepClick={(step) => {
          const path = contestStepPath(evaluationId, step)
          if (path) void navigate(path)
        }}
      />

      {mayUpload && (
        <Card className="es-bundleUp">
          <div className="es-bundleUp__row">
            <div
              className="es-bundleUp__drop"
              data-over={over || undefined}
              onDragOver={(event) => {
                event.preventDefault()
                if (!bundles.busy) setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(event) => {
                event.preventDefault()
                setOver(false)
                if (!bundles.busy) void bundles.send(Array.from(event.dataTransfer.files))
              }}
            >
              <svg
                className="es-bundleUp__icon"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
              </svg>
              <div className="es-bundleUp__text">
                <h2 className="es-bundleUp__title">Upload bundles</h2>
                <p className="es-bundleUp__hint">
                  Drop the scanner&apos;s PDFs here, or choose them from this computer.
                </p>
              </div>
              <label className="es-btn es-btn--primary es-bundleUp__pick">
                Choose PDFs
                <input
                  type="file"
                  className="es-sr-only"
                  accept="application/pdf,.pdf"
                  multiple
                  disabled={bundles.busy}
                  aria-label="Scanned PDF"
                  onChange={(event) => {
                    void bundles.send(Array.from(event.target.files ?? []))
                    event.target.value = ''
                  }}
                />
              </label>
            </div>
            <ul className="es-bundleUp__tips">
              <li>
                One PDF per bundle, as the scanner makes it. Up to 600 pages or 200 MB each, and{' '}
                {MAX_FILES} files at a time.
              </li>
              <li>Scan at 300 DPI, greyscale or colour. Avoid heavy compression.</li>
              {handwriting ? (
                <li>
                  Keep each student&apos;s sheets together, <strong>labelled sheet on top</strong>.
                  Sheets after it are given to that student until the next label.
                </li>
              ) : (
                <li>Every drawing needs its own label. A sheet without one is set aside.</li>
              )}
            </ul>
          </div>
          {bundles.checking && (
            <p className="es-scan__progress es-bundleUp__progress" role="status">
              Checking which of these are already uploaded…
            </p>
          )}
          {sending && (
            <div className="es-scan__progress es-bundleUp__progress" role="status">
              <span>
                {sending.total > 1 && `Sending ${sending.index} of ${sending.total} · `}
                {sending.fraction < 1
                  ? `${sending.total > 1 ? '' : 'Sending '}${sending.name}… ${Math.round(sending.fraction * 100)}%`
                  : `${sending.name} sent. Queuing it to be read…`}
              </span>
              <span className="es-scan__bar" aria-hidden="true">
                <span style={{ width: `${Math.round(sending.fraction * 100)}%` }} />
              </span>
              {sending.total > 1 && (
                <Button
                  className="es-bundleUp__stop"
                  variant="ghost"
                  size="sm"
                  disabled={bundles.stopping}
                  onClick={bundles.stop}
                >
                  {bundles.stopping ? 'Stopping after this file…' : 'Stop'}
                </Button>
              )}
            </div>
          )}
          {refusal && (
            <p className="es-signin__failure es-bundleUp__failure" role="alert">
              {refusal.message}
            </p>
          )}
          {outcome && (
            <div
              className="es-bundleUp__outcome"
              role={outcome.failed.length || outcome.refused ? 'alert' : 'status'}
            >
              <div className="es-bundleUp__outcomeHead">
                <p className="es-bundleUp__summary">{summary(outcome)}</p>
                <Button variant="ghost" size="sm" onClick={bundles.dismiss}>
                  Dismiss
                </Button>
              </div>
              {outcome.refused && <p className="es-bundleUp__failure">{outcome.refused}</p>}
              {outcome.stopped && (
                <p className="es-bundleUp__note">
                  Stopped. Choose the same files again to send the rest; those already in are
                  skipped.
                </p>
              )}
              {outcome.failed.length > 0 && (
                <>
                  <ul className="es-bundleUp__list">
                    {outcome.failed.map((failed, at) => (
                      <li key={`${failed.name}-${at}`}>
                        <span className="es-mono">{failed.name}</span>: {failed.reason}
                      </li>
                    ))}
                  </ul>
                  <p className="es-bundleUp__note">
                    Choose the same files again to send these; those already in are skipped.
                  </p>
                </>
              )}
              {outcome.skipped.length > 0 && (
                <details className="es-bundleUp__skipped">
                  <summary>Already uploaded, skipped ({outcome.skipped.length})</summary>
                  <ul className="es-bundleUp__list">
                    {outcome.skipped.map((name, at) => (
                      <li key={`${name}-${at}`} className="es-mono">
                        {name}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </Card>
      )}

      <Card flush className="es-entriesCard">
        <div className="es-entTabs" role="tablist" aria-label="View">
          <button
            type="button"
            role="tab"
            className="es-entTabs__tab"
            aria-selected={filters.view === 'entries'}
            onClick={() => setFilter({ view: 'entries' })}
          >
            Entries
            {allEntries !== undefined && (
              <span className="es-entTabs__count">{N.format(allEntries)}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            className="es-entTabs__tab"
            aria-selected={filters.view === 'bundles'}
            onClick={() => setFilter({ view: 'bundles' })}
          >
            Uploaded bundles
            {batches.data && <span className="es-entTabs__count">{N.format(rows.length)}</span>}
          </button>
        </div>

        {filters.view === 'bundles' ? (
          <Bundles
            evaluationId={evaluationId}
            rows={rows}
            pending={batches.isPending}
            handwriting={handwriting}
          />
        ) : (
          <EntryGrid
            evaluationId={evaluationId}
            filters={filters}
            setFilter={setFilter}
            counts={counts.data?.data}
            rows={tiles.data?.data ?? []}
            total={tiles.data?.meta?.total ?? 0}
            pending={tiles.isPending}
            error={tiles.error}
            onOpen={setOpened}
            mayChange={mayUpload}
            pagesOf={pagesOf}
          />
        )}
      </Card>

      <EntryDetail
        evaluationId={evaluationId}
        opened={opened}
        mayChange={mayUpload}
        onOpen={setOpened}
        onClose={() => setOpened(null)}
      />
    </div>
  )
}
