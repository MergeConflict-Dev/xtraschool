import type { EvaluationOut, ResultRowOut, ResultsOut } from '@extraschool/api-client'
import {
  Button,
  Card,
  nextSort,
  Pager,
  Pill,
  type PillTone,
  Select,
  SortHeader,
  type SortState,
  toast,
} from '@extraschool/ui'
import { type ReactNode, useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { ResultDetail } from '../evaluations/ResultDetail'
import { useEntryOptions } from '../evaluations/useEvaluate'
import {
  downloadResultPdf,
  type RankBy,
  resultsXlsxUrl,
  useResults,
} from '../evaluations/useResults'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')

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

/** Marks read best highest first; names, classes and ranks from the top. */
const FIRST_DESC = (key: string) => key === 'total' || key === 'ai' || key.startsWith('mark:')

const RANKED: SortState = { key: 'rank', direction: 'asc' }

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
      step="Analytical report"
      title="Analytical report"
      lede="The final marks, ranked. Equal marks share a rank."
      actions={
        mayExport ? (
          <a className="es-btn" href={resultsXlsxUrl(evaluationId, rankBy)} download>
            Export Excel
          </a>
        ) : undefined
      }
    >
      {(contest) => (
        <Body contest={contest} rankBy={rankBy} setRankBy={setRankBy} mayExport={mayExport} />
      )}
    </ContestPage>
  )
}

/** The coordinator select's "everyone" value: "" already means "no coordinator". */
const EVERYONE = '\u0000'

function Body({
  contest,
  rankBy,
  setRankBy,
  mayExport,
}: {
  contest: EvaluationOut
  rankBy: RankBy
  setRankBy: (rankBy: RankBy) => void
  mayExport: boolean
}) {
  const [paper, setPaper] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [klass, setKlass] = useState<number | null>(null)
  const [coordinator, setCoordinator] = useState<string | null>(null)
  const coordinators = useEntryOptions(contest.id).data?.data.coordinators ?? []
  const [sort, setSort] = useState<SortState>(RANKED)
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState<ResultRowOut | null>(null)
  const found = useResults(contest.id, {
    paper,
    rankBy,
    q,
    klass,
    coordinator,
    sort: sort.key,
    dir: sort.direction,
    page,
  })
  const data = found.data?.data

  if (found.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(found.error, 'The results could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  const onSort = (key: string) => {
    setSort(nextSort(sort, key, FIRST_DESC(key) ? 'desc' : 'asc'))
    setPage(1)
  }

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
                setKlass(null)
                setCoordinator(null)
                setSort(RANKED)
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
            {data.classes.length > 1 && (
              <Select
                label="Class"
                labelHidden
                value={klass === null ? '' : String(klass)}
                onChange={(event) => {
                  const value = event.target.value
                  setKlass(value === '' ? null : Number(value))
                  setPage(1)
                }}
              >
                <option value="">All classes</option>
                {data.classes.map((c) => (
                  <option key={c.key} value={String(c.key)}>
                    {c.label}
                  </option>
                ))}
              </Select>
            )}
            {coordinators.length > 1 && (
              <Select
                label="Coordinator"
                labelHidden
                value={coordinator ?? EVERYONE}
                onChange={(event) => {
                  const value = event.target.value
                  setCoordinator(value === EVERYONE ? null : value)
                  setPage(1)
                }}
              >
                <option value={EVERYONE}>All coordinators</option>
                {coordinators.map((c) => (
                  <option key={c || 'none'} value={c}>
                    {c || 'No coordinator'}
                  </option>
                ))}
              </Select>
            )}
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
            {q || klass !== null || coordinator !== null
              ? 'No student matches.'
              : 'Nothing on this paper is marked yet.'}
          </p>
        ) : (
          <div className="es-results__scroll">
            <table className="es-runs es-results__table">
              <thead>
                <tr>
                  <SortHeader sortKey="rank" sort={sort} onSort={onSort}>
                    Rank
                  </SortHeader>
                  <SortHeader sortKey="student" sort={sort} onSort={onSort}>
                    Student
                  </SortHeader>
                  <SortHeader sortKey="class" sort={sort} onSort={onSort}>
                    Class
                  </SortHeader>
                  {data.columns.map((c) => (
                    <SortHeader
                      key={c.key}
                      sortKey={`mark:${c.key}`}
                      sort={sort}
                      onSort={onSort}
                      className="es-runs__n es-results__criterion"
                      title={c.name}
                    >
                      <span className="es-results__criterionName">
                        {c.name} <span className="es-muted">/{c.max}</span>
                      </span>
                    </SortHeader>
                  ))}
                  <SortHeader sortKey="total" sort={sort} onSort={onSort} className="es-runs__n">
                    Total
                  </SortHeader>
                  <SortHeader sortKey="ai" sort={sort} onSort={onSort} className="es-runs__n">
                    AI
                  </SortHeader>
                  <SortHeader sortKey="status" sort={sort} onSort={onSort}>
                    Status
                  </SortHeader>
                  {mayExport && (
                    <th scope="col" className="es-results__pdfHead">
                      <span className="es-sr-only">Result PDF</span>
                    </th>
                  )}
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
                    {mayExport && (
                      <td className="es-results__pdf">
                        <ResultPdf
                          evaluationId={contest.id}
                          entryId={row.entry_id}
                          student={row.student}
                          rankBy={rankBy}
                          compact
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data.total > 0 && (
          <Pager
            page={page}
            pageSize={data.page_size}
            total={data.total}
            itemLabel="students"
            onPageChange={setPage}
          />
        )}
      </Card>

      <ResultDetail
        evaluationId={contest.id}
        row={opened ? { ...opened, rankText: `rank ${opened.rank} in ${opened.rank_in}` } : null}
        outOf={data.out_of}
        onClose={() => setOpened(null)}
        actions={
          mayExport && opened ? (
            <ResultPdf
              evaluationId={contest.id}
              entryId={opened.entry_id}
              student={opened.student}
              rankBy={rankBy}
            />
          ) : undefined
        }
      />
    </>
  )
}

/** One student's result as a PDF: in the row (compact) and in the panel. */
function ResultPdf({
  evaluationId,
  entryId,
  student,
  rankBy,
  compact = false,
}: {
  evaluationId: string
  entryId: string
  student: string
  rankBy: RankBy
  compact?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      await downloadResultPdf(evaluationId, entryId, rankBy)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The PDF could not be made.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      variant="soft"
      size={compact ? 'sm' : 'md'}
      loading={busy}
      aria-label={`Download the result PDF of ${student}`}
      onClick={(event) => {
        // In a row, a click would also open the panel.
        event.stopPropagation()
        void download()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {compact ? 'PDF' : 'Download PDF'}
    </Button>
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
