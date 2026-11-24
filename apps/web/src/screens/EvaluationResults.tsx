import type { EvaluationOut, ResultRowOut, ResultsOut } from '@extraschool/api-client'
import { Card, Pager, Pill, type PillTone, Select, SlideOver } from '@extraschool/ui'
import { type ReactNode, useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { useEntry } from '../evaluations/useEntries'
import { useReview } from '../evaluations/useHumanCheck'
import { type RankBy, resultsXlsxUrl, useResults } from '../evaluations/useResults'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

const mark = (value: string | number) => String(Number(value))
const plural = (n: number, one: string, many: string) => `${N.format(n)} ${n === 1 ? one : many}`

const STATUS: Record<ResultRowOut['status'], { label: string; tone: PillTone }> = {
  changed: { label: 'Changed', tone: 'accent' },
  accepted: { label: 'Checked', tone: 'success' },
  confirmed: { label: 'Confirmed', tone: 'neutral' },
  flagged: { label: 'For the organiser', tone: 'danger' },
  ai_only: { label: 'AI only', tone: 'neutral' },
}

const MEDAL: Record<number, PillTone> = { 1: 'gold', 2: 'silver', 3: 'bronze' }

const ACTIONS: Record<string, string> = {
  accepted: 'Accepted the AI marks',
  changed: 'Changed the marks',
  flagged: 'Flagged for the organiser',
  confirmed: 'Confirmed with the rest',
}

/**
 * PT-027. The ranked results, one paper at a time.
 *
 * A paper decides the columns -- its criteria and total -- so the page
 * shows one paper at a time, ranked within each class unless asked
 * otherwise. Final marks are the person's where they changed them, else
 * the AI's. A row opens the sheet with its marks and history.
 */
export function EvaluationResults() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const [rankBy, setRankBy] = useState<RankBy>('class')
  const mayExport = role === 'admin' || role === 'organiser' || role === 'evaluator'
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Results"
      title="Results"
      lede="The final marks, ranked. Equal marks share a rank."
      actions={
        mayExport ? (
          <a className="es-btn" href={resultsXlsxUrl(evaluationId, rankBy)} download>
            Export Excel
          </a>
        ) : undefined
      }
    >
      {(contest) => <Body contest={contest} rankBy={rankBy} setRankBy={setRankBy} />}
    </ContestPage>
  )
}

function Body({
  contest,
  rankBy,
  setRankBy,
}: {
  contest: EvaluationOut
  rankBy: RankBy
  setRankBy: (rankBy: RankBy) => void
}) {
  const [paper, setPaper] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState<ResultRowOut | null>(null)
  const found = useResults(contest.id, { paper, rankBy, q, page })
  const data = found.data?.data

  if (found.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(found.error, 'The results could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  if (!data.paper) {
    return (
      <Card>
        <p className="es-muted">
          No question papers yet. Set them up in{' '}
          <Link className="es-linkBtn" to={`/evaluations/${contest.id}/setup`}>
            Setup
          </Link>
          ; the results then appear here as sheets are marked.
        </p>
      </Card>
    )
  }

  return (
    <>
      {data.papers.length > 1 && (
        <div className="es-viewSwitch es-results__papers" role="tablist" aria-label="Paper">
          {data.papers.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === data.paper?.id}
              onClick={() => {
                setPaper(p.id)
                setPage(1)
              }}
            >
              {p.name} <span className="es-hc__count">{N.format(p.marked)}</span>
            </button>
          ))}
        </div>
      )}

      <Summary data={data} evaluationId={contest.id} />

      <Card flush className="es-people es-results">
        <div className="es-people__head">
          <div>
            <h2 className="es-people__title">{data.paper.name}</h2>
            <p className="es-muted es-results__classes">
              {data.paper.classes.join(', ')} · out of {data.out_of}
              {data.version !== null && data.version > 1 ? ` · version ${data.version}` : ''}
            </p>
          </div>
          <div className="es-people__tools">
            <Select
              label="Rank within"
              labelHidden
              value={rankBy}
              onChange={(event) => {
                setRankBy(event.target.value as RankBy)
                setPage(1)
              }}
            >
              <option value="class">Rank within each class</option>
              <option value="state">Rank within each state</option>
              <option value="overall">Rank across the paper</option>
            </Select>
            <div className="es-people__search">
              <SearchBox
                value={q}
                onSearch={(value) => {
                  setQ(value)
                  setPage(1)
                }}
                placeholder="Name, REG NO or school"
              />
            </div>
          </div>
        </div>

        {data.rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">
            {q ? 'No student matches.' : 'Nothing on this paper is marked yet.'}
          </p>
        ) : (
          <div className="es-results__scroll">
            <table className="es-runs es-results__table">
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Student</th>
                  <th scope="col">Class</th>
                  {data.columns.map((c) => (
                    <th
                      key={c.key}
                      scope="col"
                      className="es-runs__n es-results__criterion"
                      title={c.name}
                    >
                      <span>{c.name}</span>
                      <span className="es-muted"> /{c.max}</span>
                    </th>
                  ))}
                  <th scope="col" className="es-runs__n">
                    Total
                  </th>
                  <th scope="col" className="es-runs__n">
                    AI
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr
                    key={row.entry_id}
                    className="es-results__row"
                    tabIndex={0}
                    onClick={() => setOpened(row)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setOpened(row)
                      }
                    }}
                    aria-label={`${row.student}, rank ${row.rank} in ${row.rank_in}`}
                  >
                    <td>
                      <Rank rank={row.rank} />
                    </td>
                    <td className="es-results__student">
                      <span className="es-evaluate__name">{row.student}</span>
                      <span className="es-muted es-evaluate__meta">
                        <span className="es-mono">{row.reg_no}</span>
                        <span className="es-evaluate__school"> · {row.school}</span>
                      </span>
                    </td>
                    <td>{row.class_label}</td>
                    {data.columns.map((c) => (
                      <td key={c.key} className="es-runs__n">
                        {mark(row.marks[c.key] ?? 0)}
                      </td>
                    ))}
                    <td className="es-runs__n">
                      <strong>{mark(row.total)}</strong>
                    </td>
                    <td className="es-runs__n es-muted">{mark(row.ai_total)}</td>
                    <td>
                      <Pill tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Pill>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data.total > data.page_size && (
          <Pager
            page={page}
            pageSize={data.page_size}
            total={data.total}
            itemLabel="students"
            onPageChange={setPage}
          />
        )}
      </Card>

      <Detail
        evaluationId={contest.id}
        row={opened}
        outOf={data.out_of}
        onClose={() => setOpened(null)}
      />
    </>
  )
}

function Rank({ rank }: { rank: number }) {
  const tone = MEDAL[rank]
  return tone ? (
    <Pill tone={tone} className="es-results__rank">
      {rank}
    </Pill>
  ) : (
    <span className="es-results__rank es-results__rank--plain">{rank}</span>
  )
}

function Summary({ data, evaluationId }: { data: ResultsOut; evaluationId: string }) {
  const notes: ReactNode[] = []
  if (data.not_marked > 0) {
    notes.push(
      <li key="not-marked">
        {plural(data.not_marked, 'submission on this paper is', 'submissions on this paper are')}{' '}
        not marked yet, so not in the results —{' '}
        <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/evaluate`}>
          mark them on Evaluate
        </Link>
        .
      </li>,
    )
  }
  if (data.flagged > 0) {
    notes.push(
      <li key="flagged">
        {plural(data.flagged, 'is', 'are')} flagged for the organiser and not final yet —{' '}
        <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/human-check`}>
          see Human check
        </Link>
        .
      </li>,
    )
  }
  return (
    <div className="es-results__summary">
      <p className="es-muted">
        {plural(data.total, 'student', 'students')} on this paper
        {data.changed > 0 ? ` · ${plural(data.changed, 'mark', 'marks')} changed by a person` : ''}
      </p>
      {notes.length > 0 && <ul className="es-results__notes">{notes}</ul>}
    </div>
  )
}

function Detail({
  evaluationId,
  row,
  outOf,
  onClose,
}: {
  evaluationId: string
  row: ResultRowOut | null
  outOf: number
  onClose: () => void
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
        row
          ? `${row.reg_no} · ${row.class_label} · ${row.school} · rank ${row.rank} in ${row.rank_in}`
          : undefined
      }
      footer={
        row ? (
          <Link
            className="es-btn"
            to={`/evaluations/${evaluationId}/human-check?entry=${row.entry_id}`}
          >
            Open in human check
          </Link>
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
                      {found.model} · {found.paper}, version {found.version}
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
