import type { ActivityOut, DashboardOut } from '@extraschool/api-client'
import { Card } from '@extraschool/ui'
import { useQuery } from '@tanstack/react-query'
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router'

import { api, errorMessage } from '../api/client'
import { SpendCards } from './SpendCards'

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
 * What needs a person first, as one banner per problem, each with the way
 * to the step that fixes it; then the three stages every sheet goes
 * through, and how far each class has got. Every number comes from the
 * step it summarises, so the Overview cannot disagree with it.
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
      <SpendCards
        spentUsd={data.spend.spent_usd}
        toMark={data.spend.to_mark}
        inrPerUsd={data.spend.inr_per_usd}
        standIn={data.spend.stand_in}
      />
      <Progress evaluationId={evaluationId} data={data} />
    </>
  )
}

/**
 * The last few things done, as one line at the foot of the page. Only an
 * admin is sent the activity; for anybody else there is nothing to show.
 */
export function OverviewRecent({ evaluationId }: { evaluationId: string }) {
  const overview = useContestOverview(evaluationId)
  const lines = overview.data?.data.recent
  if (!lines) return null
  return <Recent evaluationId={evaluationId} lines={lines} />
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
      why: 'Their file has not been uploaded, or its name matched no register number.',
      to: `${base}/students?status=missing`,
      action: 'See who',
      tone: 'warning',
    },
    {
      key: 'duplicates',
      count: a.duplicates,
      title: a.duplicates === 1 ? 'student has two sheets' : 'students have two sheets',
      why: 'Two files for one register number. Keep one.',
      to: `${base}/entries?kind=duplicate`,
      action: 'Resolve',
      tone: 'danger',
    },
    {
      key: 'unknown',
      count: a.unknown,
      title: a.unknown === 1 ? 'unmatched page' : 'unmatched pages',
      why: 'A file name that is no register number in the master. Assign each file to its student.',
      to: `${base}/entries?kind=unknown`,
      action: 'Assign',
      tone: 'danger',
    },
    {
      key: 'no_code',
      count: a.no_code,
      title: a.no_code === 1 ? 'page with no label' : 'pages with no label',
      why: 'From a bundle uploaded with QR labels, before Dec 2026. Assign each, or remove blanks.',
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
      action: 'Re-mark',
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

/**
 * One full-width banner per problem, worst-first as listed: a bold count
 * and what it means, then the one button that goes to the fix. Banners
 * rather than cards, because each is a sentence to read, not a figure to
 * compare.
 */
function Attention({ evaluationId, data }: { evaluationId: string; data: DashboardOut }) {
  const list = problems(evaluationId, data)
  return (
    <section className="es-ovBanners" aria-label="Needs attention">
      {list.length === 0 ? (
        <p className="es-ovBanner" data-tone="ok">
          <CheckIcon />
          <span className="es-ovBanner__text">
            <strong>Nothing needs attention.</strong> Every sheet is where it should be.
          </span>
        </p>
      ) : (
        <ul className="es-ovBanners__list">
          {list.map((p) => (
            <li key={p.key} className="es-ovBanner" data-tone={p.tone}>
              <WarnIcon />
              <span className="es-ovBanner__text">
                <strong>
                  {N.format(p.count)} {p.title}.
                </strong>{' '}
                {p.why}
              </span>
              <Link className="es-btn es-btn--sm es-ovBanner__go" to={p.to}>
                {p.action}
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

/**
 * The three stages a sheet goes through, in order and joined by arrows,
 * then every class as a tile: how many students, and one bar that shows
 * received, marked and checked laid over each other against the class.
 */
function Progress({ evaluationId, data }: { evaluationId: string; data: DashboardOut }) {
  return (
    <Card className="es-ovProgress">
      <h2 className="es-ovTitle">Progress</h2>
      <ol className="es-ovStages" aria-label="Progress of the contest">
        <Stage
          n={1}
          label="Sheets received"
          value={data.received}
          detail={`of ${N.format(data.students)}`}
          fraction={pct(data.received, data.students)}
        />
        <Arrow />
        <Stage
          n={2}
          label="Marked by the AI"
          value={data.marked}
          detail={`${pct(data.marked, data.received)}% of received`}
          fraction={pct(data.marked, data.received)}
        />
        <Arrow />
        <Stage
          n={3}
          label="Checked by a person"
          value={data.checked}
          detail={`${pct(data.checked, data.marked)}% of marked`}
          fraction={pct(data.checked, data.marked)}
          note={
            data.in_check > 0 ? (
              <Link className="es-ovStage__note" to={`/evaluations/${evaluationId}/human-check`}>
                {N.format(data.in_check)} in the check · {N.format(data.attention.to_check)} left
              </Link>
            ) : undefined
          }
          title={checkRule(data)}
        />
      </ol>

      {data.by_class.length > 0 && (
        <>
          <div className="es-ovClassHead">
            <h3 className="es-ovSubtitle">By class · students and sheets received</h3>
            <ul className="es-ovLegend" aria-hidden="true">
              <li data-k="received">Received</li>
              <li data-k="marked">Marked</li>
              <li data-k="checked">Checked</li>
            </ul>
          </div>
          <ul className="es-ovTiles" aria-label="Progress by class">
            {data.by_class.map((c) => (
              <li key={c.label} className="es-ovTile" data-band={classBand(c.label)}>
                <span className="es-ovTile__name">{c.label}</span>
                <span className="es-ovTile__n">{N.format(c.students)}</span>
                <span
                  className="es-ovTile__bar"
                  role="meter"
                  aria-label={`${c.label} received`}
                  aria-valuemin={0}
                  aria-valuemax={c.students}
                  aria-valuenow={c.received}
                  title={`Received ${N.format(c.received)} · marked ${N.format(c.marked)} · checked ${N.format(c.checked)}`}
                >
                  <span data-k="received" style={{ width: `${pct(c.received, c.students)}%` }} />
                  <span data-k="marked" style={{ width: `${pct(c.marked, c.students)}%` }} />
                  <span data-k="checked" style={{ width: `${pct(c.checked, c.students)}%` }} />
                </span>
                <span className="es-ovTile__of">
                  {N.format(c.received)} / {N.format(c.students)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}

/** Each stage's bar wears its own colour, the same as in the class tiles. */
const STAGE_KIND = ['received', 'marked', 'checked'] as const

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10 }

/** A class's number from its label: "Class VIII" is 8, "Class 3" is 3. */
function classNumber(label: string): number | undefined {
  const word = label.trim().split(/\s+/).pop()?.toUpperCase() ?? ''
  if (/^\d+$/.test(word)) return Number(word)
  if (!/^[IVX]+$/.test(word)) return undefined
  let total = 0
  for (let i = 0; i < word.length; i++) {
    const here = ROMAN[word.charAt(i)] ?? 0
    const next = ROMAN[word.charAt(i + 1)] ?? 0
    total += here < next ? -here : here
  }
  return total
}

/**
 * Which band a class is in, for its colour on the class tiles: before
 * Class I, I to V, VI to VIII, IX and X, XI and XII.
 */
function classBand(label: string): string | undefined {
  const n = classNumber(label)
  if (n === undefined) return /K\s*G|NURSERY|PRE/i.test(label) ? 'pre' : undefined
  if (n <= 5) return 'primary'
  if (n <= 8) return 'middle'
  if (n <= 10) return 'secondary'
  return 'senior'
}

function Stage({
  n,
  label,
  value,
  detail,
  fraction,
  note,
  title,
}: {
  n: number
  label: string
  value: number
  detail: string
  fraction: number
  note?: ReactNode
  title?: string
}) {
  return (
    <li className="es-ovStage" data-k={STAGE_KIND[n - 1]} title={title}>
      <span className="es-ovStage__num" aria-hidden="true">
        {n}
      </span>
      <span className="es-ovStage__label">{label}</span>
      <span className="es-ovStage__value">
        <strong>{N.format(value)}</strong> <span className="es-ovStage__detail">{detail}</span>
      </span>
      <span className="es-ovStage__bar" aria-hidden="true">
        <span style={{ width: `${fraction}%` }} />
      </span>
      {note}
    </li>
  )
}

function Arrow() {
  return (
    <li className="es-ovStages__arrow" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="14" height="14">
        <path
          d="M3 8h10M9 4l4 4-4 4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </li>
  )
}

const SCOPE: Record<string, string> = {
  class: 'per class',
  state: 'per state',
  overall: 'overall',
}

/** The human check's rule, as a sentence: the third stage's tooltip. */
function checkRule(data: DashboardOut): string {
  const r = data.rule
  const parts = [
    r.top_n > 0 ? `the top ${r.top_n} ${SCOPE[r.top_scope] ?? r.top_scope}` : null,
    r.include_flagged ? 'everything the AI flags' : null,
    r.sample_pct > 0 ? `a ${r.sample_pct}% sample of the rest` : null,
  ].filter(Boolean)
  return parts.length > 0
    ? `A person checks ${parts.join(', ')}.`
    : 'No rule yet: nothing is put in front of a person.'
}

// ------------------------------------------------------------- recent

function Recent({ evaluationId, lines }: { evaluationId: string; lines: ActivityOut[] }) {
  return (
    <section className="es-ovFoot" aria-labelledby="ov-recent">
      <h2 id="ov-recent" className="es-ovFoot__title">
        Recent activity
      </h2>
      {lines.length === 0 ? (
        <p className="es-ovFoot__none">Nothing done yet.</p>
      ) : (
        <ol className="es-ovFoot__list">
          {lines.slice(0, 3).map((line) => (
            <li key={line.id}>
              <span className="es-ovFoot__what">{line.what}</span>
              {line.target ? <Fragment> · {line.target}</Fragment> : null} · {line.actor_name} ·{' '}
              <time dateTime={line.at}>{WHEN.format(new Date(line.at))}</time>
            </li>
          ))}
        </ol>
      )}
      <Link className="es-ovFoot__all" to={`/evaluations/${evaluationId}/audit`}>
        See all in Audit
      </Link>
    </section>
  )
}

// -------------------------------------------------------------- icons

function WarnIcon() {
  return (
    <svg
      className="es-ovBanner__icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <path
        d="M8 2.2 14.5 13.5h-13L8 2.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M8 6.5v3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11.6" r="0.8" fill="currentColor" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg
      className="es-ovBanner__icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <path
        d="M3.5 8.5l3 3 6-7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
