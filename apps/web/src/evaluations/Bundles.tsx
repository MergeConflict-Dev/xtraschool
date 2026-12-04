import type { BatchOut, SheetOut } from '@extraschool/api-client'
import { Pager, Pill, SlideOver, type PillTone } from '@extraschool/ui'
import { useState } from 'react'

import { isActive, useBatch } from './useBatches'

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

export function statusOf(batch: BatchOut): { tone: PillTone; label: string } {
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
 * Every PDF uploaded to a contest, and what was read off each (PT-012).
 * Moved out of the page when PT-014 put the entries beside it.
 */
/**
 * Bundles a page. The API returns every bundle of a contest -- a state
 * scans a few dozen -- so the paging is here; newest first, as it comes.
 */
const BUNDLE_PAGE_SIZE = 20

export function Bundles({
  evaluationId,
  rows,
  pending,
  handwriting,
}: {
  evaluationId: string
  rows: readonly BatchOut[]
  pending: boolean
  handwriting: boolean
}) {
  const [opened, setOpened] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const batches = { isPending: pending }
  const pageCount = Math.max(1, Math.ceil(rows.length / BUNDLE_PAGE_SIZE))
  const current = Math.min(page, pageCount)
  const shown = rows.slice((current - 1) * BUNDLE_PAGE_SIZE, current * BUNDLE_PAGE_SIZE)

  return (
    <>
      {/* Sits inside the entries card, under its own tab, which names it. */}
      <div className="es-bundles">
        <table className="es-runs es-batches">
          <caption className="es-sr-only">Uploaded bundles</caption>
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
              shown.map((batch) => {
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
        {rows.length > 0 && (
          <Pager
            className="es-bundles__pager"
            page={current}
            pageSize={BUNDLE_PAGE_SIZE}
            total={rows.length}
            itemLabel={rows.length === 1 ? 'bundle' : 'bundles'}
            onPageChange={setPage}
          />
        )}
      </div>

      <BatchDetail
        evaluationId={evaluationId}
        batchId={opened}
        handwriting={handwriting}
        onClose={() => setOpened(null)}
      />
    </>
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
