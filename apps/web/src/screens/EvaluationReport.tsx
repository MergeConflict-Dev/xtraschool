import type { EvaluationOut, ReportOut, ReportRowOut } from '@extraschool/api-client'
import {
  Button,
  Card,
  initials,
  nextSort,
  NumericInput,
  Pager,
  Pill,
  type PillTone,
  SearchSelect,
  Select,
  SortHeader,
  toast,
} from '@extraschool/ui'
import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { ResultDetail } from '../evaluations/ResultDetail'
import {
  downloadReportPdf,
  filterQuery,
  NO_FILTERS,
  RANK_ORDER,
  readFilters,
  type ReportFilters,
  type ReportOrder,
  type ReportSort,
  type ReportStatus,
  reportXlsxUrl,
  type Scope,
  useReport,
} from '../evaluations/useReport'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')

/** Marks read best highest first; names and ranks from the top. */
const FIRST_DESC = new Set<ReportSort>(['final', 'ai', 'change', 'flags'])
const mark = (value: string | number) => String(Number(value))
const pct = (value: string | null | undefined) =>
  value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`

const STATUS: Record<ReportStatus, { label: string; tone: PillTone }> = {
  changed: { label: 'Changed', tone: 'accent' },
  accepted: { label: 'Checked', tone: 'success' },
  confirmed: { label: 'Confirmed', tone: 'neutral' },
  flagged: { label: 'For the organiser', tone: 'danger' },
  ai_only: { label: 'AI only', tone: 'neutral' },
}

const FLAGS: Record<string, string> = {
  blank: 'Blank',
  off_theme: 'Off theme',
  incomplete: 'Incomplete',
  poor_scan: 'Poor scan',
  not_original: 'Not original',
}

const SCOPES: Record<Scope, string> = {
  class: 'per class',
  state: 'per state',
  school: 'per school',
  overall: 'overall',
}

const MEDAL: Record<number, PillTone> = { 1: 'gold', 2: 'silver', 3: 'bronze' }

/**
 * PT-032. Every marked student on one leaderboard, across papers.
 *
 * Papers have different totals, so students are compared by percentage.
 * The filters live in the URL -- a view can be sent to someone -- and the
 * Excel export carries exactly the filters on screen.
 */
export function EvaluationReport() {
  const { evaluationId = '' } = useParams()
  const [params] = useSearchParams()
  const { role } = useCurrentSession()
  const mayExport = role === 'admin' || role === 'organiser' || role === 'evaluator'
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Merged report"
      title="Merged report"
      lede="Every marked student across papers, compared by percentage."
      actions={
        mayExport ? (
          <>
            <PdfButton evaluationId={evaluationId} filters={readFilters(params)} />
            <a className="es-btn" href={reportXlsxUrl(evaluationId, readFilters(params))} download>
              Export Excel
            </a>
          </>
        ) : undefined
      }
    >
      {(contest) => <Body contest={contest} />}
    </ContestPage>
  )
}

/** PT-033: the view on screen as a PDF to print or send. */
function PdfButton({ evaluationId, filters }: { evaluationId: string; filters: ReportFilters }) {
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      await downloadReportPdf(evaluationId, filters)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The PDF could not be made.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button variant="soft" loading={busy} onClick={() => void download()}>
      Download PDF
    </Button>
  )
}

function Body({ contest }: { contest: EvaluationOut }) {
  const [params, setParams] = useSearchParams()
  const filters = readFilters(params)
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState<ReportRowOut | null>(null)
  const [order, setOrder] = useState<ReportOrder>(RANK_ORDER)
  const found = useReport(contest.id, filters, page, order)
  const data = found.data?.data
  const sort = { key: order.sort, direction: order.dir }
  const onSort = (key: string) => {
    const next = nextSort(sort, key, FIRST_DESC.has(key as ReportSort) ? 'desc' : 'asc')
    setOrder({ sort: next.key as ReportSort, dir: next.direction })
    setPage(1)
  }

  const set = (patch: Partial<ReportFilters>) => {
    setParams(filterQuery({ ...filters, ...patch }), { replace: true })
    setPage(1)
  }

  if (found.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(found.error, 'The report could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  const filtered = filterQuery(filters).toString() !== ''
  if (data.kpis.students === 0 && !filtered) {
    return (
      <Card>
        <p className="es-muted">
          Nobody is marked yet. Mark the sheets on{' '}
          <Link className="es-linkBtn" to={`/evaluations/${contest.id}/evaluate`}>
            Evaluate
          </Link>
          ; the report then fills in.
        </p>
      </Card>
    )
  }

  return (
    <>
      <Kpis data={data} />
      {/* Keyed by Top N so its box empties when the chip is removed. */}
      <FilterBar key={String(filters.topN)} data={data} filters={filters} set={set} />
      <Showing data={data} filters={filters} set={set} />

      <Card flush className="es-people es-report">
        {data.rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">No student matches these filters.</p>
        ) : (
          <div className="es-results__scroll">
            <table className="es-runs es-report__table">
              <thead>
                <tr>
                  <SortHeader sortKey="rank" sort={sort} onSort={onSort}>
                    Rank
                  </SortHeader>
                  <SortHeader sortKey="name" sort={sort} onSort={onSort}>
                    Student
                  </SortHeader>
                  <SortHeader sortKey="class" sort={sort} onSort={onSort}>
                    Class
                  </SortHeader>
                  <SortHeader
                    sortKey="school"
                    sort={sort}
                    onSort={onSort}
                    className="es-report__wide"
                  >
                    School
                  </SortHeader>
                  <SortHeader sortKey="paper" sort={sort} onSort={onSort}>
                    Paper
                  </SortHeader>
                  <SortHeader
                    sortKey="final"
                    sort={sort}
                    onSort={onSort}
                    className="es-runs__n es-report__final"
                  >
                    Final
                  </SortHeader>
                  <SortHeader sortKey="ai" sort={sort} onSort={onSort} className="es-runs__n">
                    AI
                  </SortHeader>
                  <SortHeader sortKey="change" sort={sort} onSort={onSort} className="es-runs__n">
                    Change
                  </SortHeader>
                  <SortHeader sortKey="flags" sort={sort} onSort={onSort}>
                    Flags
                  </SortHeader>
                  <SortHeader
                    sortKey="checked_by"
                    sort={sort}
                    onSort={onSort}
                    className="es-report__wide"
                  >
                    Checked by
                  </SortHeader>
                  <SortHeader sortKey="status" sort={sort} onSort={onSort}>
                    Status
                  </SortHeader>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => {
                  const rank = filters.topN ? row.scope_rank : row.rank
                  const change = Number(row.change)
                  return (
                    <tr
                      key={row.entry_id}
                      className="es-results__row"
                      tabIndex={0}
                      aria-label={`${row.student}, rank ${rank}`}
                      onClick={() => setOpened(row)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setOpened(row)
                        }
                      }}
                    >
                      <td>
                        {MEDAL[rank] ? (
                          <Pill tone={MEDAL[rank]} className="es-results__rank">
                            {rank}
                          </Pill>
                        ) : (
                          <span className="es-results__rank es-results__rank--plain">{rank}</span>
                        )}
                      </td>
                      <td className="es-results__student">
                        <span className="es-report__who">
                          <span className="es-report__avatar" aria-hidden="true">
                            {initials(row.student)}
                          </span>
                          <span>
                            <span className="es-evaluate__name">{row.student}</span>
                            <span className="es-report__tag es-mono">{row.reg_no}</span>
                          </span>
                        </span>
                      </td>
                      <td>{row.class_label}</td>
                      <td className="es-report__wide">
                        {row.school}
                        <span className="es-muted es-report__state"> · {row.state}</span>
                      </td>
                      <td>{row.paper}</td>
                      <td className="es-runs__n es-report__final">
                        <strong>{pct(row.pct)}</strong>
                        <span className="es-muted es-report__of">
                          {mark(row.total)} / {row.out_of}
                        </span>
                      </td>
                      <td className="es-runs__n es-mono es-muted">{mark(row.ai_total)}</td>
                      <td
                        className="es-runs__n es-mono es-report__change"
                        data-dir={change > 0 ? 'up' : change < 0 ? 'down' : undefined}
                      >
                        {change === 0 ? '—' : `${change > 0 ? '+' : '−'}${mark(Math.abs(change))}`}
                      </td>
                      <td>
                        {row.flags.map((f) => (
                          <Pill key={f} tone="danger" className="es-hc__chip">
                            {FLAGS[f] ?? f}
                          </Pill>
                        ))}
                      </td>
                      <td className="es-report__wide">{row.checked_by ?? '—'}</td>
                      <td>
                        <Pill tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Pill>
                      </td>
                    </tr>
                  )
                })}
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
        row={
          opened
            ? {
                ...opened,
                rankText: `${pct(opened.pct)} · rank ${filters.topN ? opened.scope_rank : opened.rank}`,
              }
            : null
        }
        outOf={opened?.out_of ?? 0}
        onClose={() => setOpened(null)}
      />
    </>
  )
}

function Kpis({ data }: { data: ReportOut }) {
  const { kpis } = data
  const checkedShare = kpis.students
    ? Math.round((kpis.checked_by_person / kpis.students) * 100)
    : 0
  const tiles: { label: string; value: string; note?: string }[] = [
    { label: 'Students marked', value: N.format(kpis.students) },
    { label: 'Average', value: pct(kpis.average_pct) },
    {
      label: 'Spread',
      value: kpis.spread_pct === null ? '—' : `±${Number(kpis.spread_pct).toFixed(1)}`,
      note: 'points',
    },
    { label: 'Highest', value: pct(kpis.highest_pct) },
    { label: 'Top 5% starts at', value: pct(kpis.top5_from_pct) },
    {
      label: 'Checked by a person',
      value: N.format(kpis.checked_by_person),
      note: `${checkedShare}%`,
    },
  ]
  return (
    <dl className="es-report__kpis" role="group" aria-label="The report in figures">
      {tiles.map((t) => (
        <div key={t.label} className="es-reconcile__figure">
          <dt>{t.label}</dt>
          <dd>
            {t.value}
            {t.note && <span className="es-reconcile__note">{t.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The coordinator select's value for "no coordinator": "" is "everyone". */
const NO_COORDINATOR = '\u0000'

function FilterBar({
  data,
  filters,
  set,
}: {
  data: ReportOut
  filters: ReportFilters
  set: (patch: Partial<ReportFilters>) => void
}) {
  const [top, setTop] = useState(filters.topN ? String(filters.topN) : '')
  const { options } = data
  return (
    <Card className="es-report__filters">
      <SearchSelect
        label="State"
        value={filters.state ?? ''}
        onChange={(value) => set({ state: value || null })}
        searchPlaceholder="Search states"
        options={[
          { value: '', label: 'All states' },
          ...options.states.map((s) => ({ value: s, label: s })),
        ]}
      />
      <SearchSelect
        label="Class"
        value={filters.klass === null ? '' : String(filters.klass)}
        onChange={(value) => set({ klass: value === '' ? null : Number(value) })}
        searchPlaceholder="Search classes"
        options={[
          { value: '', label: 'All classes' },
          ...options.classes.map((c) => ({ value: String(c.key), label: c.label })),
        ]}
      />
      <SearchSelect
        label="School"
        value={filters.school ?? ''}
        onChange={(value) => set({ school: value || null })}
        searchPlaceholder="Search schools"
        options={[
          { value: '', label: 'All schools' },
          ...options.schools.map((s) => ({ value: s, label: s })),
        ]}
      />
      {options.coordinators.length > 0 && (
        <SearchSelect
          label="Coordinator"
          value={
            filters.coordinator === null
              ? ''
              : filters.coordinator === ''
                ? NO_COORDINATOR
                : filters.coordinator
          }
          onChange={(value) =>
            set({ coordinator: value === '' ? null : value === NO_COORDINATOR ? '' : value })
          }
          searchPlaceholder="Search coordinators"
          options={[
            { value: '', label: 'All coordinators' },
            ...options.coordinators.map((c) => ({
              value: c || NO_COORDINATOR,
              label: c || 'No coordinator',
            })),
          ]}
        />
      )}
      <Select
        label="Status"
        value={filters.status ?? ''}
        onChange={(e) => set({ status: (e.target.value || null) as ReportStatus | null })}
      >
        <option value="">Any status</option>
        {(Object.keys(STATUS) as ReportStatus[]).map((s) => (
          <option key={s} value={s}>
            {STATUS[s].label}
          </option>
        ))}
      </Select>
      <Select
        label="Flags"
        value={filters.flag ?? ''}
        onChange={(e) => set({ flag: e.target.value || null })}
      >
        <option value="">Any</option>
        <option value="any">Any AI flag</option>
        {options.flags.map((f) => (
          <option key={f} value={f}>
            {FLAGS[f] ?? f}
          </option>
        ))}
      </Select>
      <div className="es-report__top">
        <NumericInput
          label="Top"
          compact
          placeholder="All"
          value={top}
          onValueChange={setTop}
          onCommit={(value) => set({ topN: value && value > 0 ? value : null })}
          min={1}
          max={1000}
          decimals={0}
          fieldClassName="es-report__topN"
        />
        <Select
          label="Within"
          value={filters.topScope}
          onChange={(e) => set({ topScope: e.target.value as Scope })}
        >
          {(Object.keys(SCOPES) as Scope[]).map((s) => (
            <option key={s} value={s}>
              {SCOPES[s]}
            </option>
          ))}
        </Select>
      </div>
      <div className="es-people__search es-report__search">
        <SearchBox
          value={filters.q}
          onSearch={(q) => set({ q })}
          placeholder="Name, REG NO or school"
        />
      </div>
      {filterQuery(filters).toString() !== '' && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setTop('')
            set(NO_FILTERS)
          }}
        >
          Reset
        </Button>
      )}
    </Card>
  )
}

function Showing({
  data,
  filters,
  set,
}: {
  data: ReportOut
  filters: ReportFilters
  set: (patch: Partial<ReportFilters>) => void
}) {
  const chips: { label: string; clear: Partial<ReportFilters> }[] = []
  if (filters.state) chips.push({ label: filters.state, clear: { state: null } })
  if (filters.klass !== null) {
    const label = data.options.classes.find((c) => c.key === filters.klass)?.label
    chips.push({ label: label ?? `Class ${filters.klass}`, clear: { klass: null } })
  }
  if (filters.school) chips.push({ label: filters.school, clear: { school: null } })
  if (filters.coordinator !== null)
    chips.push({
      label: filters.coordinator || 'No coordinator',
      clear: { coordinator: null },
    })
  if (filters.status) chips.push({ label: STATUS[filters.status].label, clear: { status: null } })
  if (filters.flag)
    chips.push({
      label: filters.flag === 'any' ? 'Any AI flag' : `AI: ${FLAGS[filters.flag] ?? filters.flag}`,
      clear: { flag: null },
    })
  if (filters.q) chips.push({ label: `“${filters.q}”`, clear: { q: '' } })
  if (filters.topN)
    chips.push({ label: `Top ${filters.topN} ${SCOPES[filters.topScope]}`, clear: { topN: null } })

  return (
    <div className="es-report__showing">
      <p className="es-muted">
        Showing <strong>{N.format(data.total)}</strong> {data.total === 1 ? 'student' : 'students'}
        {data.not_marked > 0 && ` · ${N.format(data.not_marked)} not marked yet, so not here`}
      </p>
      {chips.length > 0 && (
        <ul className="es-report__chips" aria-label="Filters applied">
          {chips.map((chip) => (
            <li key={chip.label}>
              <button
                type="button"
                className="es-report__chip"
                aria-label={`Remove ${chip.label}`}
                onClick={() => set(chip.clear)}
              >
                {chip.label} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {filters.topN && data.tied_groups > 0 && (
        <p className="es-hint es-report__tie">
          {data.tied_groups === 1 ? 'One group has' : `${N.format(data.tied_groups)} groups have`}{' '}
          more than {filters.topN} because of a tie at the cut-off. Tied students share a rank, and
          all of them are shown.
        </p>
      )}
    </div>
  )
}
