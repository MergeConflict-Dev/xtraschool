import { ApiError } from '@extraschool/api-client'
import { Card, EVALUATION_PHASES, StepStrip } from '@extraschool/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { Bundles } from '../evaluations/Bundles'
import { contestStepPath, contestSteps } from '../evaluations/contestSteps'
import { EntryDetail } from '../evaluations/EntryDetail'
import { EntryGrid, type Opened } from '../evaluations/EntryGrid'
import { ENTRIES_KEY, isActive, useBatches, useUploadBatch } from '../evaluations/useBatches'
import { useEntries, useEntryCounts, useEntryFilters } from '../evaluations/useEntries'
import { useEvaluation } from '../evaluations/useEvaluations'

const N = new Intl.NumberFormat('en-IN')

/**
 * PT-012 and PT-014. Scanned bundles in; the entries they made out.
 *
 * One PDF per bundle, as the scanner makes it. Its page order is the scan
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
  const upload = useUploadBatch(evaluationId)
  const [progress, setProgress] = useState<{ name: string; fraction: number } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [opened, setOpened] = useState<Opened | null>(null)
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

  async function send(files: FileList | null) {
    setFailure(null)
    // One after another, in the order chosen: each is its own batch, and a
    // failure names the file it happened to.
    for (const file of Array.from(files ?? [])) {
      setProgress({ name: file.name, fraction: 0 })
      try {
        await upload.mutateAsync({
          file,
          onProgress: (fraction) => setProgress({ name: file.name, fraction }),
        })
      } catch (error) {
        // The PUT to storage fails with a plain Error whose message already
        // says what happened; only the API's own errors need translating.
        const reason =
          error instanceof ApiError || !(error instanceof Error)
            ? errorMessage(error, 'The upload failed. Try again.')
            : error.message
        setFailure(`${file.name}: ${reason}`)
        break
      }
    }
    setProgress(null)
  }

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

  return (
    <div className="es-page">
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
              · Upload the scanner&apos;s PDF, then check what it made: every student&apos;s
              submission, and the pages that need a person.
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
        <Card>
          <h2 className="es-panelHeading">Upload a bundle</h2>
          <div className="es-scan">
            <div className="es-scan__pick">
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                disabled={progress !== null}
                aria-label="Scanned PDF"
                onChange={(event) => {
                  void send(event.target.files)
                  event.target.value = ''
                }}
              />
              {progress && (
                <div className="es-scan__progress" role="status">
                  <span>
                    {progress.fraction < 1
                      ? `Sending ${progress.name}… ${Math.round(progress.fraction * 100)}%`
                      : `${progress.name} sent. Queuing it to be read…`}
                  </span>
                  <span className="es-scan__bar" aria-hidden="true">
                    <span style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
                  </span>
                </div>
              )}
              {failure && (
                <p className="es-signin__failure" role="alert">
                  {failure}
                </p>
              )}
            </div>
            <ul className="es-scan__tips">
              <li>One PDF per bundle, as the scanner makes it — up to 600 pages or 200 MB.</li>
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
        </Card>
      )}

      <div className="es-viewSwitch" role="tablist" aria-label="View">
        <button
          type="button"
          role="tab"
          aria-selected={filters.view === 'entries'}
          onClick={() => setFilter({ view: 'entries' })}
        >
          Entries
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filters.view === 'bundles'}
          onClick={() => setFilter({ view: 'bundles' })}
        >
          Uploaded bundles
          {batches.data && <span className="es-tabs__count">{N.format(rows.length)}</span>}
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
          filters={filters}
          setFilter={setFilter}
          counts={counts.data?.data}
          rows={tiles.data?.data ?? []}
          total={tiles.data?.meta?.total ?? 0}
          pending={tiles.isPending}
          error={tiles.error}
          onOpen={setOpened}
        />
      )}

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
