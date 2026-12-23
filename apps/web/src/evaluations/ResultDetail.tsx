import { SlideOver } from '@extraschool/ui'
import { type ReactNode, useState } from 'react'
import { Link } from 'react-router'

import { errorMessage } from '../api/client'
import { useEntry } from './useEntries'
import { useReview } from './useHumanCheck'

const WHEN = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const mark = (value: string | number) => String(Number(value))

const ACTIONS: Record<string, string> = {
  accepted: 'Accepted the AI marks',
  changed: 'Changed the marks',
  flagged: 'Flagged for the organiser',
  confirmed: 'Confirmed with the rest',
}

/** What the panel needs to know about the row that opened it. */
export interface DetailRow {
  entry_id: string
  student: string
  reg_no: string
  class_label: string
  school: string
  total: string
  ai_total: string
  /** "rank 2 in Class I", shown under the name. */
  rankText: string
}

/**
 * One student's sheet and final marks, opened from the Analytical report or the merged
 * report: the scan, the AI's note, AI and final marks, the reason, the
 * history, and a way into the human check.
 */
export function ResultDetail({
  evaluationId,
  row,
  outOf,
  onClose,
  actions,
}: {
  evaluationId: string
  row: DetailRow | null
  outOf: number
  onClose: () => void
  /** More buttons for the footer, before the way into the human check. */
  actions?: ReactNode
}) {
  const entryId = row?.entry_id ?? null
  const entry = useEntry(evaluationId, entryId)
  const review = useReview(evaluationId, entryId)
  const [page, setPage] = useState(0)
  const pages = entry.data?.data.pages ?? []
  const shown = pages[Math.min(page, Math.max(pages.length - 1, 0))]
  const found = review.data?.data

  return (
    <SlideOver
      open={row !== null}
      onClose={() => {
        setPage(0)
        onClose()
      }}
      width="wide"
      title={row?.student ?? ''}
      description={
        row ? `${row.reg_no} · ${row.class_label} · ${row.school} · ${row.rankText}` : undefined
      }
      footer={
        row ? (
          <>
            {actions}
            <Link
              className="es-btn"
              to={`/evaluations/${evaluationId}/human-check?entry=${row.entry_id}`}
            >
              Open in human check
            </Link>
          </>
        ) : undefined
      }
    >
      {row && (
        <div className="es-results__detail">
          <div className="es-results__sheet">
            {pages.length > 1 && (
              <div className="es-hc__pages">
                <button
                  type="button"
                  className="es-linkBtn"
                  disabled={page === 0}
                  onClick={() => setPage((p) => p - 1)}
                >
                  ‹ Previous
                </button>
                <span>
                  Sheet {page + 1} of {pages.length}
                </span>
                <button
                  type="button"
                  className="es-linkBtn"
                  disabled={page >= pages.length - 1}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next ›
                </button>
              </div>
            )}
            {shown ? (
              <img src={shown.image_url} alt={`Sheet ${page + 1} of ${row.student}`} />
            ) : (
              <p className="es-muted">Loading the sheet…</p>
            )}
          </div>
          <div className="es-results__marks">
            {review.isError ? (
              <p className="es-notice" role="alert">
                {errorMessage(review.error, 'The marks could not be loaded.')}
              </p>
            ) : !found ? (
              <p className="es-muted">Loading…</p>
            ) : (
              <>
                {found.note && (
                  <div className="es-hc__observation">
                    <p>{found.note}</p>
                    <p className="es-muted">
                      {found.confidence !== null && (
                        <>Confidence {Math.round(found.confidence * 100)}% · </>
                      )}
                      {found.paper}, version {found.version}
                    </p>
                  </div>
                )}
                <table className="es-hc__table">
                  <thead>
                    <tr>
                      <th scope="col">Criterion</th>
                      <th scope="col" className="es-runs__n">
                        AI
                      </th>
                      <th scope="col" className="es-runs__n">
                        Final
                      </th>
                      <th scope="col" className="es-runs__n">
                        Max
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {found.criteria.map((c) => (
                      <tr key={c.key}>
                        <th scope="row">
                          <span className="es-hc__criterion">{c.name}</span>
                          {c.ai_reason && (
                            <span className="es-muted es-hc__reason">AI: {c.ai_reason}</span>
                          )}
                        </th>
                        <td className="es-runs__n">{mark(c.ai_mark)}</td>
                        <td className="es-runs__n">
                          <strong>{mark(c.final_mark)}</strong>
                        </td>
                        <td className="es-runs__n es-muted">{c.max}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td className="es-runs__n">{mark(row.ai_total)}</td>
                      <td className="es-runs__n">
                        <strong>{mark(row.total)}</strong>
                      </td>
                      <td className="es-runs__n es-muted">{outOf}</td>
                    </tr>
                  </tfoot>
                </table>
                {found.reason && <p className="es-hc__said">“{found.reason}”</p>}
                <section className="es-hc__history" aria-label="History">
                  <h3 className="es-hc__historyTitle">History</h3>
                  {found.history.length === 0 ? (
                    <p className="es-muted">Nobody has decided on these marks yet.</p>
                  ) : (
                    <ol>
                      {found.history.map((line, i) => (
                        <li key={i}>
                          <span>
                            <strong>{ACTIONS[line.action] ?? line.action}</strong>
                            {line.total !== null && <> — {mark(line.total)}</>}
                          </span>
                          {line.reason && <span className="es-hc__said">“{line.reason}”</span>}
                          <span className="es-muted">
                            {line.by ?? 'Someone'} · {WHEN.format(new Date(line.at))}
                            {line.bulk ? ' · in one go' : ''}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}
    </SlideOver>
  )
}
