import type { CoordinatorTallyOut, SchoolTallyOut } from '@extraschool/api-client'
import { Card } from '@extraschool/ui'
import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import { ContestPage } from '../evaluations/ContestPage'
import { studentsCsvUrl, useReconcile } from '../evaluations/useReconcile'

const N = new Intl.NumberFormat('en-IN')

/** Rows a page, as the tables page through schools or coordinators. */
const PER_PAGE = [8, 25, 50, 100] as const

/**
 * PT-016. After every school's bundle, the same question: what is still
 * missing, and whose is it?
 *
 * Four figures, the things that need a person (resolved on the entries
 * screen, which is where the sheets are), and the gaps two ways -- by
 * school, and by coordinator, because a coordinator is who gets the call.
 * Every "missing" number opens the students it counts.
 */
export function EvaluationReconcile() {
  const { evaluationId = '' } = useParams()
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Reconcile"
      title="Reconcile"
      lede="Who has sent sheets, and who has not."
    >
      {() => <Body evaluationId={evaluationId} />}
    </ContestPage>
  )
}

type View = 'school' | 'coordinator'

function Body({ evaluationId }: { evaluationId: string }) {
  const summary = useReconcile(evaluationId)
  const [view, setView] = useState<View>('school')
  const [q, setQ] = useState('')
  const [state, setState] = useState('')
  const [page, setPage] = useState(1)
  const [perPage, setPerPage] = useState<number>(PER_PAGE[0])
  const data = summary.data?.data
  const states = useMemo(
    () => [...new Set((data?.by_school ?? []).map((row) => row.state))],
    [data?.by_school],
  )

  if (summary.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(summary.error, 'The figures could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  if (data.students === 0) {
    return (
      <Card>
        <p className="es-muted">
          No students yet. Upload the student master on the{' '}
          <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
            overview
          </Link>{' '}
          first; this page then shows whose sheets have arrived.
        </p>
      </Card>
    )
  }

  const students = (filters: Record<string, string>) =>
    `/evaluations/${evaluationId}/students?${new URLSearchParams(filters).toString()}`
  const entries = (kind: string) => `/evaluations/${evaluationId}/entries?kind=${kind}`
  const attention = data.duplicates + data.unknown + data.no_code
  const share = Math.round((data.received / data.students) * 100)

  const choose = (next: View) => {
    setView(next)
    setQ('')
    setPage(1)
  }
  const perPageChanged = (n: number) => {
    setPerPage(n)
    setPage(1)
  }

  return (
    <>
      <Card className="es-rfig">
        <dl className="es-rfig__grid" role="group" aria-label="This contest so far">
          <Figure label="Students" value={data.students} />
          <Figure label="Received" value={data.received} note={`${share}%`} tone="good" />
          <Figure
            label="Missing"
            value={data.missing}
            tone={data.missing > 0 ? 'warn' : 'good'}
            to={data.missing > 0 ? students({ status: 'missing' }) : undefined}
          />
          <Figure
            label="Need a person"
            value={attention}
            tone={attention > 0 ? 'warn' : 'good'}
            to={attention > 0 ? `/evaluations/${evaluationId}/entries` : undefined}
          />
        </dl>
        <span className="es-rfig__bar" title={`${share}% received`} aria-hidden="true">
          <span style={{ width: `${share}%` }} />
        </span>
      </Card>

      {attention > 0 && (
        <Card className="es-reconcile__attention">
          <h2 className="es-panelHeading">To sort out on the entries screen</h2>
          <ul>
            {data.duplicates > 0 && (
              <li>
                <Link className="es-linkBtn" to={entries('duplicate')}>
                  {N.format(data.duplicates)}{' '}
                  {data.duplicates === 1 ? 'student has' : 'students have'} more than one submission
                </Link>{' '}
                — keep the right one.
              </li>
            )}
            {data.unknown > 0 && (
              <li>
                <Link className="es-linkBtn" to={entries('unknown')}>
                  {N.format(data.unknown)} {data.unknown === 1 ? 'page has' : 'pages have'} a label
                  for nobody in the master
                </Link>{' '}
                — add the students to the master and they match on their own, or give each page by
                hand.
              </li>
            )}
            {data.no_code > 0 && (
              <li>
                <Link className="es-linkBtn" to={entries('no_code')}>
                  {N.format(data.no_code)} {data.no_code === 1 ? 'page has' : 'pages have'} no label
                </Link>{' '}
                — give each to its student, or throw it away.
              </li>
            )}
          </ul>
        </Card>
      )}

      <Card flush className="es-rtable">
        <div className="es-entTabs" role="tablist" aria-label="Group by">
          <button
            type="button"
            role="tab"
            className="es-entTabs__tab"
            aria-selected={view === 'school'}
            onClick={() => choose('school')}
          >
            By school
            <span className="es-entTabs__count">{N.format(data.by_school.length)}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="es-entTabs__tab"
            aria-selected={view === 'coordinator'}
            onClick={() => choose('coordinator')}
          >
            By coordinator
            <span className="es-entTabs__count">{N.format(data.by_coordinator.length)}</span>
          </button>
        </div>

        <div className="es-rtable__tools">
          <div className="es-rtable__search">
            <SearchBox
              key={view}
              value={q}
              onSearch={(value) => {
                setQ(value)
                setPage(1)
              }}
              placeholder={
                view === 'school' ? 'Search by school or state' : 'Search by coordinator'
              }
            />
          </div>
          {view === 'school' && states.length > 1 && (
            <label className="es-rtable__select">
              <span className="es-sr-only">State</span>
              <select
                value={state}
                onChange={(event) => {
                  setState(event.target.value)
                  setPage(1)
                }}
              >
                <option value="">All states</option>
                {states.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {view === 'school' ? (
          <SchoolTable
            rows={data.by_school}
            q={q}
            state={state}
            students={students}
            page={page}
            perPage={perPage}
            onPage={setPage}
            onPerPage={perPageChanged}
          />
        ) : (
          <CoordinatorTable
            rows={data.by_coordinator}
            q={q}
            students={students}
            csv={(coordinator) => studentsCsvUrl(evaluationId, { status: 'missing', coordinator })}
            page={page}
            perPage={perPage}
            onPage={setPage}
            onPerPage={perPageChanged}
          />
        )}
      </Card>
    </>
  )
}

function Figure({
  label,
  value,
  note,
  tone,
  to,
}: {
  label: string
  value: number
  note?: string
  tone?: 'good' | 'warn'
  to?: string | undefined
}) {
  const inner = (
    <>
      <dt>{label}</dt>
      <dd>
        {N.format(value)}
        {note && <span className="es-rfig__note">{note}</span>}
      </dd>
    </>
  )
  return to ? (
    <Link className="es-rfig__figure" data-tone={tone} to={to}>
      {inner}
    </Link>
  ) : (
    <div className="es-rfig__figure" data-tone={tone}>
      {inner}
    </div>
  )
}

function Received({ received, students }: { received: number; students: number }) {
  const share = students === 0 ? 0 : Math.round((received / students) * 100)
  return (
    <span className="es-rtable__received">
      <span className="es-rtable__of">
        {N.format(received)} of {N.format(students)}
      </span>
      <span className="es-rtable__bar" title={`${share}% received`}>
        <span style={{ width: `${share}%` }} data-done={share === 100 || undefined} />
      </span>
    </span>
  )
}

function Missing({ n, to }: { n: number; to: string }) {
  return n === 0 ? (
    <span className="es-reconcile__done">All in</span>
  ) : (
    <Link className="es-rtable__missing" to={to}>
      {N.format(n)} missing
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path
          d="m6 3.5 4.5 4.5L6 12.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </Link>
  )
}

/**
 * "Showing 1 to 8 of 33 schools", how many a page, and the two arrows. The
 * tables are short lists already in memory, so paging is only for the eye.
 */
function Paging({
  page,
  perPage,
  total,
  noun,
  onPage,
  onPerPage,
}: {
  page: number
  perPage: number
  total: number
  noun: string
  onPage: (page: number) => void
  onPerPage: (perPage: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / perPage))
  const first = total === 0 ? 0 : (page - 1) * perPage + 1
  const last = Math.min(page * perPage, total)
  return (
    <nav className="es-rtable__foot" aria-label="Pages">
      <p className="es-rtable__showing">
        Showing {N.format(first)} to {N.format(last)} of {N.format(total)} {noun}
      </p>
      <div className="es-rtable__paging">
        <label className="es-rtable__per">
          Rows per page
          <select value={perPage} onChange={(event) => onPerPage(Number(event.target.value))}>
            {PER_PAGE.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="es-rtable__arrow"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          ‹
        </button>
        <span className="es-rtable__page">
          Page {N.format(page)} of {N.format(pages)}
        </span>
        <button
          type="button"
          className="es-rtable__arrow"
          aria-label="Next page"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          ›
        </button>
      </div>
    </nav>
  )
}

/** The rows on this page, with the page clamped to the ones that exist. */
function pageOf<T>(rows: readonly T[], page: number, perPage: number) {
  const pages = Math.max(1, Math.ceil(rows.length / perPage))
  const current = Math.min(Math.max(1, page), pages)
  return { current, shown: rows.slice((current - 1) * perPage, current * perPage) }
}

type Tally = { schools: number; students: number; received: number }

function SchoolTable({
  rows,
  q,
  state,
  students,
  page,
  perPage,
  onPage,
  onPerPage,
}: {
  rows: readonly SchoolTallyOut[]
  q: string
  state: string
  students: (filters: Record<string, string>) => string
  page: number
  perPage: number
  onPage: (page: number) => void
  onPerPage: (perPage: number) => void
}) {
  const matching = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return rows.filter(
      (r) =>
        (!state || r.state === state) &&
        (!needle || `${r.school} ${r.state}`.toLowerCase().includes(needle)),
    )
  }, [rows, q, state])

  // A state's line counts all its matching schools, not only the ones on
  // this page, so a state split across two pages reads the same on both.
  const byState = useMemo(() => {
    const totals = new Map<string, Tally>()
    for (const r of matching) {
      const t = totals.get(r.state) ?? { schools: 0, students: 0, received: 0 }
      totals.set(r.state, {
        schools: t.schools + 1,
        students: t.students + r.students,
        received: t.received + r.received,
      })
    }
    return totals
  }, [matching])

  if (matching.length === 0) return <p className="es-tiles__empty es-muted">No school matches.</p>

  const { current, shown } = pageOf(matching, page, perPage)
  const groups: [string, SchoolTallyOut[]][] = []
  for (const row of shown) {
    const last = groups.at(-1)
    if (last && last[0] === row.state) last[1].push(row)
    else groups.push([row.state, [row]])
  }

  return (
    <>
      <table className="es-rtable__table">
        <thead>
          <tr>
            <th scope="col">School</th>
            <th scope="col">Sheets received</th>
            <th scope="col" className="es-rtable__end">
              Missing
            </th>
          </tr>
        </thead>
        {groups.map(([name, schools]) => {
          const t = byState.get(name) ?? { schools: 0, students: 0, received: 0 }
          return (
            <tbody key={name}>
              <tr className="es-rtable__state">
                <th scope="rowgroup">
                  {name}
                  <span className="es-rtable__sub">
                    {N.format(t.schools)} {t.schools === 1 ? 'school' : 'schools'}
                  </span>
                </th>
                <td>
                  <Received received={t.received} students={t.students} />
                </td>
                <td className="es-rtable__end">
                  <Missing
                    n={t.students - t.received}
                    to={students({ status: 'missing', state: name })}
                  />
                </td>
              </tr>
              {schools.map((row) => (
                <tr key={row.school}>
                  <td className="es-rtable__school">{row.school}</td>
                  <td>
                    <Received received={row.received} students={row.students} />
                  </td>
                  <td className="es-rtable__end">
                    <Missing
                      n={row.missing}
                      to={students({ status: 'missing', state: row.state, school: row.school })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          )
        })}
      </table>
      <Paging
        page={current}
        perPage={perPage}
        total={matching.length}
        noun={matching.length === 1 ? 'school' : 'schools'}
        onPage={onPage}
        onPerPage={onPerPage}
      />
    </>
  )
}

function CoordinatorTable({
  rows,
  q,
  students,
  csv,
  page,
  perPage,
  onPage,
  onPerPage,
}: {
  rows: readonly CoordinatorTallyOut[]
  q: string
  students: (filters: Record<string, string>) => string
  csv: (coordinator: string) => string
  page: number
  perPage: number
  onPage: (page: number) => void
  onPerPage: (perPage: number) => void
}) {
  const needle = q.trim().toLowerCase()
  const matching = needle
    ? rows.filter((r) => (r.coordinator ?? 'no coordinator').toLowerCase().includes(needle))
    : rows
  const withMobile = rows.some((r) => r.coordinator_mobile)

  if (matching.length === 0) {
    return <p className="es-tiles__empty es-muted">No coordinator matches.</p>
  }

  const { current, shown } = pageOf(matching, page, perPage)

  return (
    <>
      <table className="es-rtable__table">
        <thead>
          <tr>
            <th scope="col">Coordinator</th>
            {withMobile && <th scope="col">Mobile</th>}
            <th scope="col" className="es-rtable__num">
              Schools
            </th>
            <th scope="col">Sheets received</th>
            <th scope="col" className="es-rtable__end">
              Missing
            </th>
            <th scope="col">
              <span className="es-sr-only">Download</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const who = row.coordinator ?? ''
            return (
              <tr key={`${who}|${row.coordinator_mobile ?? ''}`}>
                <td className="es-rtable__school">
                  {row.coordinator ?? <span className="es-muted">No coordinator</span>}
                </td>
                {withMobile && (
                  <td className="es-mono">
                    {row.coordinator_mobile ? (
                      <a className="es-linkBtn" href={`tel:${row.coordinator_mobile}`}>
                        {row.coordinator_mobile}
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                )}
                <td className="es-rtable__num">{N.format(row.schools)}</td>
                <td>
                  <Received received={row.received} students={row.students} />
                </td>
                <td className="es-rtable__end">
                  <Missing n={row.missing} to={students({ status: 'missing', coordinator: who })} />
                </td>
                <td className="es-rtable__end">
                  {row.missing > 0 && (
                    <a className="es-linkBtn" href={csv(who)} download>
                      Download list
                    </a>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <Paging
        page={current}
        perPage={perPage}
        total={matching.length}
        noun={matching.length === 1 ? 'coordinator' : 'coordinators'}
        onPage={onPage}
        onPerPage={onPerPage}
      />
    </>
  )
}
