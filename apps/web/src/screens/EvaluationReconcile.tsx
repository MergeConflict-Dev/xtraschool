import type { CoordinatorTallyOut, SchoolTallyOut } from '@extraschool/api-client'
import { Card } from '@extraschool/ui'
import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import { ContestPage } from '../evaluations/ContestPage'
import { studentsCsvUrl, useReconcile } from '../evaluations/useReconcile'

const N = new Intl.NumberFormat('en-IN')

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
  const data = summary.data?.data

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

  return (
    <>
      <dl className="es-reconcile__figures" role="group" aria-label="This contest so far">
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

      <div className="es-viewSwitch" role="tablist" aria-label="Group by">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'school'}
          onClick={() => setView('school')}
        >
          By school
          <span className="es-tabs__count">{N.format(data.by_school.length)}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'coordinator'}
          onClick={() => setView('coordinator')}
        >
          By coordinator
          <span className="es-tabs__count">{N.format(data.by_coordinator.length)}</span>
        </button>
      </div>

      <Card flush className="es-people">
        <div className="es-people__head">
          <h2 className="es-people__title">{view === 'school' ? 'Schools' : 'Coordinators'}</h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={q}
                onSearch={setQ}
                placeholder={view === 'school' ? 'School or state' : 'Coordinator'}
              />
            </div>
          </div>
        </div>
        {view === 'school' ? (
          <SchoolTable rows={data.by_school} q={q} students={students} />
        ) : (
          <CoordinatorTable
            rows={data.by_coordinator}
            q={q}
            students={students}
            csv={(coordinator) => studentsCsvUrl(evaluationId, { status: 'missing', coordinator })}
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
        {note && <span className="es-reconcile__note">{note}</span>}
      </dd>
    </>
  )
  return to ? (
    <Link className="es-reconcile__figure" data-tone={tone} to={to}>
      {inner}
    </Link>
  ) : (
    <div className="es-reconcile__figure" data-tone={tone}>
      {inner}
    </div>
  )
}

function Progress({ received, students }: { received: number; students: number }) {
  const share = students === 0 ? 0 : Math.round((received / students) * 100)
  return (
    <span className="es-reconcile__bar" title={`${share}% received`}>
      <span style={{ width: `${share}%` }} data-done={share === 100 || undefined} />
    </span>
  )
}

function Missing({ n, to }: { n: number; to: string }) {
  return n === 0 ? (
    <span className="es-reconcile__done">All in</span>
  ) : (
    <Link className="es-linkBtn" to={to}>
      {N.format(n)} missing
    </Link>
  )
}

function SchoolTable({
  rows,
  q,
  students,
}: {
  rows: readonly SchoolTallyOut[]
  q: string
  students: (filters: Record<string, string>) => string
}) {
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const matching = needle
      ? rows.filter((r) => `${r.school} ${r.state}`.toLowerCase().includes(needle))
      : rows
    const states = new Map<string, SchoolTallyOut[]>()
    for (const row of matching) states.set(row.state, [...(states.get(row.state) ?? []), row])
    return [...states.entries()]
  }, [rows, q])

  if (shown.length === 0) return <p className="es-tiles__empty es-muted">No school matches.</p>

  return (
    <table className="es-runs es-reconcile__table">
      <thead>
        <tr>
          <th scope="col">School</th>
          <th scope="col" className="es-runs__n">
            Students
          </th>
          <th scope="col" className="es-runs__n">
            Received
          </th>
          <th scope="col">Progress</th>
          <th scope="col">Missing</th>
        </tr>
      </thead>
      {shown.map(([state, schools]) => {
        const total = schools.reduce((sum, r) => sum + r.students, 0)
        const got = schools.reduce((sum, r) => sum + r.received, 0)
        return (
          <tbody key={state}>
            <tr className="es-reconcile__state">
              <th scope="rowgroup">{state}</th>
              <td className="es-runs__n">{N.format(total)}</td>
              <td className="es-runs__n">{N.format(got)}</td>
              <td>
                <Progress received={got} students={total} />
              </td>
              <td>
                <Missing n={total - got} to={students({ status: 'missing', state })} />
              </td>
            </tr>
            {schools.map((row) => (
              <tr key={row.school}>
                <td className="es-reconcile__school">{row.school}</td>
                <td className="es-runs__n">{N.format(row.students)}</td>
                <td className="es-runs__n">{N.format(row.received)}</td>
                <td>
                  <Progress received={row.received} students={row.students} />
                </td>
                <td>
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
  )
}

function CoordinatorTable({
  rows,
  q,
  students,
  csv,
}: {
  rows: readonly CoordinatorTallyOut[]
  q: string
  students: (filters: Record<string, string>) => string
  csv: (coordinator: string) => string
}) {
  const needle = q.trim().toLowerCase()
  const shown = needle
    ? rows.filter((r) => (r.coordinator ?? 'no coordinator').toLowerCase().includes(needle))
    : rows
  const withMobile = rows.some((r) => r.coordinator_mobile)

  if (shown.length === 0) return <p className="es-tiles__empty es-muted">No coordinator matches.</p>

  return (
    <table className="es-runs es-reconcile__table">
      <thead>
        <tr>
          <th scope="col">Coordinator</th>
          {withMobile && <th scope="col">Mobile</th>}
          <th scope="col" className="es-runs__n">
            Schools
          </th>
          <th scope="col" className="es-runs__n">
            Students
          </th>
          <th scope="col">Progress</th>
          <th scope="col">Missing</th>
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
              <td>{row.coordinator ?? <span className="es-muted">No coordinator</span>}</td>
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
              <td className="es-runs__n">{N.format(row.schools)}</td>
              <td className="es-runs__n">{N.format(row.students)}</td>
              <td>
                <Progress received={row.received} students={row.students} />
              </td>
              <td>
                <Missing n={row.missing} to={students({ status: 'missing', coordinator: who })} />
              </td>
              <td>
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
  )
}
