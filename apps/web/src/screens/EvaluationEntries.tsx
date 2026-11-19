import { ApiError, type BatchOut, type SheetOut } from '@extraschool/api-client'
import { Card, Pill, SlideOver, StepStrip, type PillTone } from '@extraschool/ui'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { contestStepPath, contestSteps } from '../evaluations/contestSteps'
import { isActive, useBatch, useBatches, useUploadBatch } from '../evaluations/useBatches'
import { useEvaluation } from '../evaluations/useEvaluations'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

/** Pages a person has to deal with: they joined nobody. */
function needsPerson(batch: BatchOut): number {
  return batch.no_code - batch.attached + batch.unknown_student + batch.foreign
}

function statusOf(batch: BatchOut): { tone: PillTone; label: string } {
  switch (batch.status) {
    case 'awaiting_upload':
      return { tone: 'neutral', label: 'Uploading' }
    case 'queued':
      return { tone: 'neutral', label: 'Waiting to be read' }
    case 'reading':
      return {
        tone: 'accent',
        label: batch.pages ? `Reading ${batch.pages_read} of ${batch.pages}` : 'Reading',
      }
    case 'done':
      return { tone: 'success', label: 'Read' }
    default:
      return { tone: 'danger', label: 'Failed' }
  }
}

/**
 * PT-012. Scanned bundles in, and what was read off them.
 *
 * One PDF per bundle, as the scanner makes it. Its page order is the scan
 * order, which is what lets an uncoded handwriting sheet join the student
 * whose labelled sheet came before it (ADR 0011). The page says so where
 * the file is chosen, because the rule depends on the operator keeping each
 * child's sheets together with the labelled one on top.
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
  const [opened, setOpened] = useState<string | null>(null)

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
            <h1>Scanned sheets</h1>
            <p className="es-hero__lede">
              {contest && (
                <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
                  {contest.name}
                </Link>
              )}{' '}
              · Upload the scanner&apos;s PDF, one bundle at a time. Every page is read for its QR
              label.
            </p>
          </div>
        </div>
      </header>

      <StepStrip
        label="Steps of this contest"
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

      <Card flush>
        <table className="es-runs es-batches">
          <caption className="es-panelHeading es-batches__caption">Uploaded bundles</caption>
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col">Uploaded</th>
              <th scope="col">Status</th>
              <th scope="col" className="es-runs__n">
                Pages
              </th>
              <th scope="col" className="es-runs__n">
                Students
              </th>
              <th scope="col" className="es-runs__n">
                Need a person
              </th>
            </tr>
          </thead>
          <tbody>
            {batches.isPending ? (
              <tr>
                <td colSpan={6} className="es-muted">
                  Loading…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="es-muted">
                  Nothing uploaded yet.
                </td>
              </tr>
            ) : (
              rows.map((batch) => {
                const status = statusOf(batch)
                const waiting = needsPerson(batch)
                return (
                  <tr
                    key={batch.id}
                    className="es-batches__row"
                    tabIndex={0}
                    onClick={() => setOpened(batch.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') setOpened(batch.id)
                    }}
                  >
                    <td>{batch.filename}</td>
                    <td>{WHEN.format(new Date(batch.created_at))}</td>
                    <td>
                      <Pill tone={status.tone} dot={isActive(batch)}>
                        {status.label}
                      </Pill>
                    </td>
                    <td className="es-runs__n">{batch.pages ?? '—'}</td>
                    <td className="es-runs__n">{N.format(batch.matched)}</td>
                    <td className="es-runs__n">
                      {batch.status === 'done' && waiting > 0 ? (
                        <Pill tone="warning">{waiting}</Pill>
                      ) : batch.status === 'done' ? (
                        '0'
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </Card>

      <BatchDetail
        evaluationId={evaluationId}
        batchId={opened}
        handwriting={handwriting}
        onClose={() => setOpened(null)}
      />
    </div>
  )
}

/** One bundle, page by page: who each page went to, and what needs a person. */
function BatchDetail({
  evaluationId,
  batchId,
  handwriting,
  onClose,
}: {
  evaluationId: string
  batchId: string | null
  handwriting: boolean
  onClose: () => void
}) {
  const detail = useBatch(evaluationId, batchId)
  const data = detail.data?.data
  const loose = data?.sheets.filter((sheet) => sheet.student_name === null) ?? []
  const submissions = group(data?.sheets ?? [])

  return (
    <SlideOver
      open={batchId !== null}
      onClose={onClose}
      width="wide"
      title={data?.batch.filename ?? 'Bundle'}
      description={
        data
          ? `${data.batch.pages ?? '?'} pages · ${statusOf(data.batch).label}${
              data.batch.error ? ` · ${data.batch.error}` : ''
            }`
          : 'Loading…'
      }
    >
      {data && (
        <div className="es-import">
          <div className="es-import__counts">
            <Count n={data.batch.matched} label="students" tone="success" />
            {handwriting && (
              <Count n={data.batch.attached} label="follow-on sheets" tone="accent" />
            )}
            <Count n={loose.length} label="need a person" tone="warning" />
          </div>

          {loose.length > 0 && (
            <>
              <h3 className="es-import__heading">Need a person</h3>
              <p className="es-import__note">
                These pages joined nobody. Reconcile, the next step, is where they are assigned.
              </p>
              <ul className="es-import__rows">
                {loose.map((sheet) => (
                  <li key={sheet.page_number}>
                    <span className="es-mono es-import__rowno">Page {sheet.page_number}</span>
                    <span className="es-import__reason">{why(sheet, handwriting)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {submissions.length > 0 && (
            <>
              <h3 className="es-import__heading">Submissions</h3>
              <ul className="es-import__rows">
                {submissions.map((run) => (
                  <li key={run.first}>
                    <span className="es-mono es-import__rowno">
                      {run.first === run.last
                        ? `Page ${run.first}`
                        : `Pages ${run.first}–${run.last}`}
                    </span>
                    <span className="es-import__rowword">{run.name}</span>
                    <span className="es-import__reason">
                      {run.reg_no} · {run.count} {run.count === 1 ? 'sheet' : 'sheets'}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </SlideOver>
  )
}

function Count({ n, label, tone }: { n: number; label: string; tone: PillTone }) {
  return (
    <div className="es-import__count">
      <Pill tone={n === 0 ? 'neutral' : tone}>{N.format(n)}</Pill>
      <span>{label}</span>
    </div>
  )
}

function why(sheet: SheetOut, handwriting: boolean): string {
  switch (sheet.reading) {
    case 'unknown_student':
      return `Its label says ${sheet.reg_no ?? '?'}, which is not in this contest's master.`
    case 'foreign':
      return 'It carries a QR code that is not an ExtraSchool label.'
    default:
      return handwriting
        ? 'No label, and no labelled sheet before it to follow.'
        : 'No label found. It may be missing, covered or unreadable.'
  }
}

/** Consecutive pages of one student, as one line: "Pages 1–3 · Dhanish". */
function group(sheets: readonly SheetOut[]) {
  const runs: { first: number; last: number; name: string; reg_no: string; count: number }[] = []
  for (const sheet of sheets) {
    if (sheet.student_name === null) continue
    const last = runs[runs.length - 1]
    if (last && sheet.joined_by === 'position' && last.last === sheet.page_number - 1) {
      last.last = sheet.page_number
      last.count += 1
    } else {
      runs.push({
        first: sheet.page_number,
        last: sheet.page_number,
        name: sheet.student_name,
        reg_no: sheet.reg_no ?? '',
        count: 1,
      })
    }
  }
  return runs
}
