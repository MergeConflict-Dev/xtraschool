import type { ActivityOut, DashboardOut } from '@extraschool/api-client'
import { Card } from '@extraschool/ui'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'

import { api, errorMessage } from '../api/client'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

export const OVERVIEW_KEY = ['evaluation-overview'] as const

export function useContestOverview(evaluationId: string) {
  return useQuery({
    queryKey: [...OVERVIEW_KEY, evaluationId] as const,
    queryFn: () => api.evaluation.contestOverview({ evaluationId }),
  })
}

/**
 * PT-037: the rest of the Overview, under the step strip.
 *
 * What needs a person first, as cards that each go to the step that fixes
 * it; then how far each class has got; then the human check's rule and the
 * last things done. Every number comes from the step it summarises, so the
 * Overview cannot disagree with it.
 */
export function OverviewPanels({ evaluationId }: { evaluationId: string }) {
  const overview = useContestOverview(evaluationId)
  if (overview.isPending) return null
  if (overview.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(overview.error, 'The progress could not be loaded.')}
      </p>
    )
  }
  const data = overview.data.data
  if (data.students === 0) return null

  return (
    <>
      <Attention evaluationId={evaluationId} data={data} />
      <div className="es-ovGrid">
        <Progress data={data} />
        <div className="es-ovSide">
          <CheckRule evaluationId={evaluationId} data={data} />
          {data.recent && <Recent evaluationId={evaluationId} lines={data.recent} />}
        </div>
      </div>
    </>
  )
}

// ---------------------------------------------------------- attention

interface Problem {
  key: string
  count: number
  title: string
  why: string
  to: string
  action: string
  tone: 'danger' | 'warning' | 'neutral'
}

function problems(evaluationId: string, data: DashboardOut): Problem[] {
  const base = `/evaluations/${evaluationId}`
  const a = data.attention
  const list: Problem[] = [
    {
      key: 'missing',
      count: a.missing,
      title: a.missing === 1 ? 'student has no sheet' : 'students have no sheet',
      why: 'Their bundle has not been scanned, or their label was not read.',
      to: `${base}/students?status=missing`,
      action: 'See who',
      tone: 'warning',
    },
    {
      key: 'duplicates',
      count: a.duplicates,
      title: a.duplicates === 1 ? 'student has two sheets' : 'students have two sheets',
      why: 'Scanned twice, or two children with one label. Keep one.',
      to: `${base}/entries?kind=duplicate`,
      action: 'Resolve',
      tone: 'danger',
    },
    {
      key: 'unknown',
      count: a.unknown,
      title: a.unknown === 1 ? 'page with an unknown label' : 'pages with an unknown label',
      why: 'A REG NO that is not in the master. Assign each to its student.',
      to: `${base}/entries?kind=unknown`,
      action: 'Assign',
      tone: 'danger',
    },
    {
      key: 'no_code',
      count: a.no_code,
      title: a.no_code === 1 ? 'page with no label' : 'pages with no label',
      why: 'No QR code was found. Assign each, or remove blanks.',
      to: `${base}/entries?kind=no_code`,
      action: 'Assign',
      tone: 'warning',
    },
    {
      key: 'no_paper',
      count: a.no_paper,
      title: a.no_paper === 1 ? 'sheet has no paper' : 'sheets have no paper',
      why: 'Their class is on no question paper, so they cannot be marked.',
      to: `${base}/setup`,
      action: 'Set up papers',
      tone: 'warning',
    },
    {
      key: 'stale',
      count: a.stale,
      title: a.stale === 1 ? 'sheet marked on an old paper' : 'sheets marked on an old paper',
      why: 'The paper changed after they were marked. Mark them again.',
      to: `${base}/evaluate`,
      action: 'Re-evaluate',
      tone: 'warning',
    },
    {
      key: 'to_check',
      count: a.to_check,
      title: a.to_check === 1 ? 'sheet waits for a person' : 'sheets wait for a person',
      why: 'In the human check and not decided yet.',
      to: `${base}/human-check`,
      action: 'Check',
      tone: 'neutral',
    },
    {
      key: 'flagged',
      count: a.flagged,
      title: a.flagged === 1 ? 'sheet flagged for you' : 'sheets flagged for you',
      why: 'A checker wants the organiser to look.',
      to: `${base}/human-check`,
      action: 'Look',
      tone: 'danger',
    },
  ]
  return list.filter((p) => p.count > 0)
}

function Attention({ evaluationId, data }: { evaluationId: string; data: DashboardOut }) {
  const list = problems(evaluationId, data)
  return (
    <section className="es-ovAttention" aria-labelledby="ov-attention">
      <h2 id="ov-attention" className="es-ovHeading">
        Needs attention
        {list.length > 0 && <span className="es-people__count">{list.length}</span>}
      </h2>
      {list.length === 0 ? (
        <p className="es-ovAllClear">Nothing needs attention. Every sheet is where it should be.</p>
      ) : (
        <ul className="es-ovCards">
          {list.map((p) => (
            <li key={p.key} className="es-ovCard" data-tone={p.tone}>
              <span className="es-ovCard__count">{N.format(p.count)}</span>
              <span className="es-ovCard__title">{p.title}</span>
              <span className="es-ovCard__why">{p.why}</span>
              <Link className="es-ovCard__go" to={p.to}>
                {p.action} →
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ----------------------------------------------------------- progress

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

function Progress({ data }: { data: DashboardOut }) {
  return (
    <Card className="es-ovProgress">
      <h2 className="es-panelHeading">Progress</h2>
      <dl className="es-ovKpis" role="group" aria-label="Progress of the contest">
        <Kpi label="Sheets received" n={data.received} of={data.students} unit="of students" />
        <Kpi label="Marked by the AI" n={data.marked} of={data.received} unit="of received" />
        <Kpi label="Checked by a person" n={data.checked} of={data.marked} unit="of marked" />
      </dl>

      <table className="es-ovClasses">
        <caption className="es-sr-only">Progress by class</caption>
        <thead>
          <tr>
            <th scope="col">Class</th>
            <th scope="col" className="es-ovNum">
              Students
            </th>
            <th scope="col">Received</th>
            <th scope="col">Marked</th>
            <th scope="col">Checked</th>
          </tr>
        </thead>
        <tbody>
          {data.by_class.map((c) => (
            <tr key={c.label}>
              <th scope="row">{c.label}</th>
              <td className="es-ovNum">{N.format(c.students)}</td>
              <td>
                <Meter n={c.received} of={c.students} label={`${c.label} received`} />
              </td>
              <td>
                <Meter n={c.marked} of={c.received} label={`${c.label} marked`} />
              </td>
              <td>
                <Meter n={c.checked} of={c.marked} label={`${c.label} checked`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

function Kpi({ label, n, of, unit }: { label: string; n: number; of: number; unit: string }) {
  return (
    <div className="es-ovKpi">
      <dt>{label}</dt>
      <dd>
        <strong>{N.format(n)}</strong>
        <span className="es-muted">
          {' '}
          · {pct(n, of)}% {unit}
        </span>
        <span className="es-ovBar" aria-hidden="true">
          <span style={{ width: `${pct(n, of)}%` }} />
        </span>
      </dd>
    </div>
  )
}

function Meter({ n, of, label }: { n: number; of: number; label: string }) {
  return (
    <span className="es-ovMeter">
      <span className="es-ovMeter__n">
        {N.format(n)}
        <span className="es-muted">/{N.format(of)}</span>
      </span>
      <span
        className="es-ovBar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={of}
        aria-valuenow={n}
      >
        <span style={{ width: `${pct(n, of)}%` }} />
      </span>
    </span>
  )
}

// -------------------------------------------------- check rule, recent

const SCOPE: Record<string, string> = {
  class: 'per class',
  state: 'per state',
  overall: 'overall',
}

function CheckRule({ evaluationId, data }: { evaluationId: string; data: DashboardOut }) {
  const r = data.rule
  const parts = [
    r.top_n > 0 ? `the top ${r.top_n} ${SCOPE[r.top_scope] ?? r.top_scope}` : null,
    r.include_flagged ? 'everything the AI flags' : null,
    r.sample_pct > 0 ? `a ${r.sample_pct}% sample of the rest` : null,
  ].filter(Boolean)
  return (
    <Card className="es-ovRule">
      <h2 className="es-panelHeading">Human check</h2>
      <p className="es-ovRule__text">
        {parts.length > 0
          ? `A person checks ${parts.join(', ')}.`
          : 'No rule yet: nothing is put in front of a person.'}
      </p>
      <p className="es-ovRule__n">
        <strong>{N.format(data.in_check)}</strong> in the check ·{' '}
        <strong>{N.format(data.attention.to_check)}</strong> left
      </p>
      <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/human-check`}>
        Open human check
      </Link>
    </Card>
  )
}

function Recent({ evaluationId, lines }: { evaluationId: string; lines: ActivityOut[] }) {
  return (
    <Card className="es-ovRecent">
      <h2 className="es-panelHeading">Recent activity</h2>
      {lines.length === 0 ? (
        <p className="es-muted">Nothing done yet.</p>
      ) : (
        <ol className="es-ovRecent__list">
          {lines.map((line) => (
            <li key={line.id}>
              <span className="es-ovRecent__what">
                <strong>{line.actor_name}</strong> · {line.what}
                {line.target ? ` · ${line.target}` : ''}
              </span>
              <span className="es-muted es-ovRecent__when">{WHEN.format(new Date(line.at))}</span>
            </li>
          ))}
        </ol>
      )}
      <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/audit`}>
        See all in Audit
      </Link>
    </Card>
  )
}
