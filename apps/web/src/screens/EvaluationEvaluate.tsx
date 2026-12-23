import type {
  EntryScoreOut,
  EvaluateOut,
  EvaluationOut,
  RunKind,
  RunOut,
} from '@extraschool/api-client'
import {
  Button,
  Card,
  ConfirmModal,
  nextSort,
  Pager,
  SearchSelect,
  Select,
  SortHeader,
  type SortState,
  toast,
} from '@extraschool/ui'
import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { EntryDetail } from '../evaluations/EntryDetail'
import type { Opened } from '../evaluations/EntryGrid'
import { MarkBreakdown } from '../evaluations/MarkBreakdown'
import { rupees } from '../evaluations/money'
import { SpendCards } from '../evaluations/SpendCards'
import {
  type EntryQuery,
  type EntrySort,
  type EntryState,
  useEntryOptions,
  useEntryScores,
  useEvaluate,
  useEvaluateActions,
} from '../evaluations/useEvaluate'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const DEFAULT_BATCH = 500
const PAGE_SIZES = [10, 25, 50, 100] as const

const mark = (value: string) => String(Number(value))
const plural = (n: number, one: string, many: string) => `${N.format(n)} ${n === 1 ? one : many}`

export { rupees }

const STATE: Record<EntryState, { label: string; tone: string }> = {
  pending: { label: 'Pending', tone: 'pending' },
  waiting: { label: 'Waiting', tone: 'waiting' },
  scored: { label: 'Marked', tone: 'marked' },
  stale: { label: 'To re-mark', tone: 'stale' },
  no_paper: { label: 'No section', tone: 'blocked' },
  duplicate: { label: 'Two submissions', tone: 'blocked' },
}

const FLAGS: Record<string, string> = {
  blank: 'Blank',
  off_theme: 'Off theme',
  incomplete: 'Incomplete',
  poor_scan: 'Poor scan',
  not_original: 'Not original',
}

/**
 * The list's sort as a column and a way, for the headers, and back. The
 * API spells each one as a word: name, name_desc; marks are highest first
 * unless turned round.
 */
function sortState(sort: EntrySort): SortState {
  if (sort === 'marks_desc') return { key: 'marks', direction: 'desc' }
  if (sort === 'marks_asc') return { key: 'marks', direction: 'asc' }
  const [key = 'name', way] = sort.split('_')
  return { key, direction: way === 'desc' ? 'desc' : 'asc' }
}

function entrySort({ key, direction }: SortState): EntrySort {
  if (key === 'marks') return direction === 'desc' ? 'marks_desc' : 'marks_asc'
  return (direction === 'desc' ? `${key}_desc` : key) as EntrySort
}

/**
 * PT-023. Send the sheets to the scorer in batches, and check any student.
 *
 * A season can bring 20,000 sheets, so marking goes a batch at a time (100
 * to 1,000). Each batch is quoted before it starts; while it goes the page
 * shows how far it has got; when it is done the page asks what next: check
 * that batch on Human check, or mark the next one.
 */
export function EvaluationEvaluate() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const [batchSize, setBatchSize] = useState(DEFAULT_BATCH)
  const [asking, setAsking] = useState<RunKind | null>(null)
  const overview = useEvaluate(evaluationId, batchSize)
  const data = overview.data?.data
  const mayRun = (contest: EvaluationOut) =>
    (role === 'admin' || role === 'organiser' || role === 'evaluator') && contest.status === 'open'

  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Evaluate"
      title="Evaluate"
      lede="The AI marks each sheet. Check any student below."
      actions={(contest) =>
        data && data.counts.entries > 0 ? (
          <HeaderAction
            data={data}
            mayRun={mayRun(contest)}
            onEvaluate={() => setAsking('pending')}
          />
        ) : null
      }
    >
      {(contest) =>
        overview.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(overview.error, 'The marking could not be loaded.')}
          </p>
        ) : !data ? (
          <p className="es-muted">Loading…</p>
        ) : (
          <Body
            contest={contest}
            data={data}
            mayRun={mayRun(contest)}
            batchSize={batchSize}
            onBatchSize={setBatchSize}
            asking={asking}
            onAsk={setAsking}
          />
        )
      }
    </ContestPage>
  )
}

function HeaderAction({
  data,
  mayRun,
  onEvaluate,
}: {
  data: EvaluateOut
  mayRun: boolean
  onEvaluate: () => void
}) {
  const pending = data.pending
  const running = data.runs[0]?.status === 'running'
  return (
    <div className="es-evalHead">
      <p className="es-evalHead__count">
        {pending.entries === 0 ? (
          'Nothing is pending'
        ) : (
          <>
            <strong>{N.format(pending.entries)}</strong>{' '}
            {pending.entries === 1 ? 'entry is' : 'entries are'} pending
          </>
        )}
      </p>
      {mayRun && (
        <Button variant="primary" disabled={running || pending.entries === 0} onClick={onEvaluate}>
          {pending.batches > 1
            ? `Evaluate next ${N.format(pending.next_batch.entries)}`
            : `Evaluate ${N.format(pending.entries)} pending`}
        </Button>
      )}
    </div>
  )
}

function Body({
  contest,
  data,
  mayRun,
  batchSize,
  onBatchSize,
  asking,
  onAsk,
}: {
  contest: EvaluationOut
  data: EvaluateOut
  mayRun: boolean
  batchSize: number
  onBatchSize: (size: number) => void
  asking: RunKind | null
  onAsk: (kind: RunKind | null) => void
}) {
  const actions = useEvaluateActions(contest.id)
  const [decided, decide] = useDecided(contest.id)
  const money = (usd: string) => rupees(usd, data.inr_per_usd)

  if (data.counts.entries === 0) {
    return (
      <Card>
        <p className="es-muted">
          No submissions yet. Upload the scanned bundles on{' '}
          <Link className="es-linkBtn" to={`/evaluations/${contest.id}/entries`}>
            Entries
          </Link>{' '}
          first; this page then marks them.
        </p>
      </Card>
    )
  }

  const run = data.runs[0]
  const running = run?.status === 'running'
  const quote = asking === 'stale' ? data.stale : data.pending
  const batch = quote.next_batch
  const finished = run && !running && run.total > 0
  const askNext = finished && !decided.has(run.id)

  const start = () => {
    const kind = asking ?? 'pending'
    actions.start.mutate(
      { kind, batchSize },
      {
        onSuccess: (response) => {
          onAsk(null)
          if (run) decide(run.id)
          const done = response.data
          if (done.status === 'done') {
            toast.success(`Marked ${plural(done.scored, 'submission', 'submissions')}.`)
          }
        },
        onError: (error) => {
          onAsk(null)
          toast.error(errorMessage(error, 'The batch could not be started.'))
        },
      },
    )
  }

  return (
    <>
      {data.stand_in && (
        <p className="es-evaluate__standin">
          <strong>Stand-in marks.</strong> The AI is not switched on yet, so the marks are made up —
          the same sheet always gets the same ones, so you can try every step with them.
        </p>
      )}

      {running && run && (
        <BatchProgress
          run={run}
          module={contest.module}
          mayStop={mayRun}
          actions={actions}
          money={money}
        />
      )}

      {askNext && run && (
        <BatchDone
          evaluationId={contest.id}
          run={run}
          data={data}
          mayRun={mayRun}
          money={money}
          onNext={() => onAsk('pending')}
          onLater={() => decide(run.id)}
        />
      )}

      <Figures data={data} />
      <SpendCards
        spentUsd={data.spent_usd}
        toMark={data.to_mark}
        inrPerUsd={data.inr_per_usd}
        standIn={data.stand_in}
      />

      {finished && !askNext && run && <LastRun run={run} money={money} />}

      {data.counts.stale > 0 && (
        <Card className="es-evaluate__stale" role="status">
          <div>
            <h2 className="es-panelHeading">
              {plural(data.counts.stale, 'sheet was', 'sheets were')} marked on an earlier version
              of the section
            </h2>
            <p className="es-muted">
              Re-mark marks them on the current version. The earlier marks are kept.
            </p>
          </div>
          {mayRun && (
            <Button variant="soft" disabled={running} onClick={() => onAsk('stale')}>
              Re-mark {N.format(data.stale.next_batch.entries)}
              {data.stale.batches > 1 ? ` of ${N.format(data.counts.stale)}` : ''}
            </Button>
          )}
        </Card>
      )}

      <Blocked data={data} evaluationId={contest.id} />

      <CheckAStudent data={data} evaluationId={contest.id} mayRun={mayRun} live={running} />

      {data.runs.length > (running ? 1 : 0) && (
        <EarlierRuns runs={data.runs.slice(running ? 1 : 0)} money={money} />
      )}

      <ConfirmModal
        open={asking !== null}
        title={
          asking === 'stale'
            ? `Re-mark ${plural(batch.entries, 'submission', 'submissions')}?`
            : `Mark ${quote.batches > 1 ? 'the next ' : ''}${plural(batch.entries, 'submission', 'submissions')}?`
        }
        message={
          <div className="es-evalQuote">
            <p>
              {plural(batch.sheets, 'sheet goes', 'sheets go')} to the AI, for about{' '}
              <strong>{money(batch.cost_usd)}</strong>
              {data.stand_in ? ' — the stand-in costs nothing' : ''}.
            </p>
            {quote.batches > 1 && (
              <p className="es-muted">
                All {N.format(quote.entries)}: {N.format(quote.batches)} batches of up to{' '}
                {N.format(data.batch_size)}, about <strong>{money(quote.cost_usd)}</strong> in all.
                Each batch is quoted and started on its own.
              </p>
            )}
            {quote.entries > Math.min(...data.batch_sizes) && (
              <Select
                label="Batch size"
                fieldClassName="es-evaluate__batch"
                value={batchSize}
                onChange={(event) => onBatchSize(Number(event.target.value))}
              >
                {data.batch_sizes.map((size) => (
                  <option key={size} value={size}>
                    {N.format(size)}
                  </option>
                ))}
              </Select>
            )}
            {!data.stand_in && Number(batch.cost_usd) === 0 && (
              <p className="es-notice" role="status">
                The AI's prices are not set, so this quote shows nothing to pay. Ask an admin to set
                them before marking a large batch.
              </p>
            )}
            <p className="es-hint">{stopNote(batchSize, contest.module)}</p>
          </div>
        }
        confirmLabel={asking === 'stale' ? 'Re-mark' : 'Start marking'}
        loading={actions.start.isPending}
        onCancel={() => onAsk(null)}
        onConfirm={start}
      />
    </>
  )
}

/**
 * The batches whose "what next?" has been answered, kept in the browser so
 * the question is asked once per batch and not again after a reload.
 */
function useDecided(evaluationId: string): [ReadonlySet<string>, (runId: string) => void] {
  const key = `es-evaluate-decided:${evaluationId}`
  const [decided, setDecided] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const decide = (runId: string) =>
    setDecided((before) => {
      const next = new Set(before).add(runId)
      try {
        localStorage.setItem(key, JSON.stringify([...next].slice(-20)))
      } catch {
        // Private mode: asked again next visit, which is harmless.
      }
      return next
    })
  return [decided, decide]
}

/** The same words before a batch starts and while it goes. */
function stopNote(size: number, module: string) {
  const unit = module === 'handwriting' ? 'submissions' : 'sheets'
  return `You can stop the batch at any point; what is marked by then stays marked. A batch stops itself at ${N.format(size)} ${unit}.`
}

function BatchProgress({
  run,
  module,
  mayStop,
  actions,
  money,
}: {
  run: RunOut
  module: string
  mayStop: boolean
  actions: ReturnType<typeof useEvaluateActions>
  money: (usd: string) => string
}) {
  const reached = run.scored + run.failed
  const share = run.total === 0 ? 0 : Math.round((reached / run.total) * 100)
  const left = timeLeft(run)
  return (
    <Card className="es-batch" data-stalled={run.stalled || undefined}>
      <div className="es-batch__head">
        <div>
          <p className="es-batch__eyebrow">
            {run.stalled
              ? 'Marking has stopped moving'
              : run.kind === 'stale'
                ? 'Re-marking a batch'
                : run.kind === 'revaluate'
                  ? 'Re-evaluating strictly'
                  : 'Marking a batch'}
          </p>
          <p className="es-batch__count" aria-live="polite">
            <strong>{N.format(run.scored)}</strong> of {N.format(run.total)} marked
          </p>
          <p className="es-muted es-batch__who">
            Started {run.started_by ? `by ${run.started_by} ` : ''}
            {WHEN.format(new Date(run.started_at))}
            {run.folder ? ` · ${run.folder}` : ''}
          </p>
        </div>
        <div className="es-batch__side">
          <span className="es-batch__share">{share}%</span>
          {mayStop && (
            <Button
              variant="danger"
              size="sm"
              loading={actions.stop.isPending}
              onClick={() =>
                actions.stop.mutate(run.id, {
                  onError: (error) =>
                    toast.error(errorMessage(error, 'The batch could not be stopped.')),
                })
              }
            >
              Stop
            </Button>
          )}
        </div>
      </div>
      <div
        className="es-batch__bar"
        role="progressbar"
        aria-label="Marked so far"
        aria-valuemin={0}
        aria-valuemax={run.total}
        aria-valuenow={reached}
      >
        <span style={{ width: `${share}%` }} />
      </div>
      <p className="es-batch__figures">
        {left && <span>{left}</span>}
        {run.failed > 0 && (
          <span>{plural(run.failed, 'could not be marked', 'could not be marked')}</span>
        )}
        {Number(run.quoted_usd) > 0 && (
          <span>
            {money(run.cost_usd)} spent of {money(run.quoted_usd)} quoted
          </span>
        )}
        <span>You can leave this page; marking carries on.</span>
      </p>
      <p className="es-hint es-batch__note">{stopNote(run.total, module)}</p>
      {run.stalled && (
        <p className="es-hint" role="status">
          Nothing has been marked since {WHEN.format(new Date(run.last_progress_at))}, so the job
          behind this batch has most likely stopped.{' '}
          {mayStop
            ? 'Stop it, then press Evaluate: the sheets not marked yet carry on in the new batch.'
            : 'Ask someone who can run marking to stop it and start it again.'}
        </p>
      )}
    </Card>
  )
}

/** "About 6 minutes left", from the pace so far. Nothing until there is one. */
function timeLeft(run: RunOut): string | null {
  const reached = run.scored + run.failed
  const spent = new Date(run.last_progress_at).getTime() - new Date(run.started_at).getTime()
  if (reached < 3 || spent <= 0 || run.stalled) return null
  const seconds = ((run.total - reached) * spent) / reached / 1000
  if (seconds < 60) return 'Less than a minute left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `About ${plural(minutes, 'minute', 'minutes')} left`
  return `About ${plural(Math.round(minutes / 60), 'hour', 'hours')} left`
}

function BatchDone({
  evaluationId,
  run,
  data,
  mayRun,
  money,
  onNext,
  onLater,
}: {
  evaluationId: string
  run: RunOut
  data: EvaluateOut
  mayRun: boolean
  money: (usd: string) => string
  onNext: () => void
  onLater: () => void
}) {
  const pending = data.pending
  const stopped = run.status !== 'done'
  return (
    <Card className="es-batchDone" role="status" data-stopped={stopped || undefined}>
      <div className="es-batchDone__head">
        <span className="es-batchDone__tick" aria-hidden="true">
          {stopped ? '■' : '✓'}
        </span>
        <div>
          <h2 className="es-panelHeading">
            {stopped ? 'Batch stopped' : 'Batch finished'}: {N.format(run.scored)} of{' '}
            {N.format(run.total)} marked
          </h2>
          <p className="es-muted">
            {run.started_by ? `${run.started_by} · ` : ''}
            {WHEN.format(new Date(run.finished_at ?? run.started_at))}
            {Number(run.quoted_usd) > 0 &&
              ` · ${money(run.cost_usd)} spent of ${money(run.quoted_usd)} quoted`}
            {run.failed > 0 &&
              ` · ${plural(run.failed, 'could not be marked', 'could not be marked')}`}
          </p>
        </div>
      </div>

      <p className="es-batchDone__ask">What next?</p>
      <div className="es-batchDone__choices">
        <Link
          className="es-batchChoice"
          data-tone="check"
          to={`/evaluations/${evaluationId}/human-check?run=${run.id}`}
          onClick={onLater}
        >
          <strong>Check this batch</strong>
          <span>
            Look at the marks that matter in these {N.format(run.scored)} on Human check before
            going on.
          </span>
        </Link>
        {mayRun && pending.entries > 0 ? (
          <button type="button" className="es-batchChoice" data-tone="next" onClick={onNext}>
            <strong>
              {pending.batches > 1
                ? `Evaluate the next ${N.format(pending.next_batch.entries)}`
                : `Evaluate the last ${N.format(pending.entries)}`}
            </strong>
            <span>
              {plural(pending.entries, 'submission is', 'submissions are')} still pending. About{' '}
              {money(pending.next_batch.cost_usd)} for the next batch.
            </span>
          </button>
        ) : (
          <div className="es-batchChoice" data-tone="done" aria-disabled="true">
            <strong>{pending.entries === 0 ? 'Nothing left to mark' : 'Next batch'}</strong>
            <span>
              {pending.entries === 0
                ? 'Every submission that can be marked is marked.'
                : 'Someone who runs marking starts the next batch.'}
            </span>
          </div>
        )}
      </div>
      <button type="button" className="es-linkBtn es-batchDone__later" onClick={onLater}>
        Decide later
      </button>
    </Card>
  )
}

function LastRun({ run, money }: { run: RunOut; money: (usd: string) => string }) {
  const reached = run.scored + run.failed
  const share = run.total === 0 ? 0 : Math.round((reached / run.total) * 100)
  return (
    <Card className="es-lastRun" data-status={run.status}>
      <div className="es-lastRun__line">
        <p>
          <span className="es-lastRun__tick" aria-hidden="true">
            {run.status === 'done' ? '✓' : '■'}
          </span>{' '}
          <strong>{run.status === 'done' ? 'Last run finished' : 'Last run stopped'}</strong>{' '}
          <span className="es-muted">
            {run.started_by ? `${run.started_by} · ` : ''}
            {WHEN.format(new Date(run.started_at))}
          </span>
        </p>
        <p className="es-muted">
          {N.format(run.scored)} of {N.format(run.total)} marked
          {run.failed > 0 && ` · ${N.format(run.failed)} could not be`}
          {Number(run.quoted_usd) > 0 &&
            ` · ${money(run.cost_usd)} spent of ${money(run.quoted_usd)} quoted`}
        </p>
      </div>
      <div className="es-lastRun__bar" aria-hidden="true">
        <span style={{ width: `${share}%` }} />
      </div>
      {run.stop_reason && <p className="es-hint">{run.stop_reason}</p>}
      {run.failures.length > 0 && (
        <details className="es-run__failures">
          <summary>Why {plural(run.failed, 'sheet was', 'sheets were')} not marked</summary>
          <ul>
            {run.failures.map((f) => (
              <li key={f.entry_id}>
                <strong>{f.student}</strong> <span className="es-mono">{f.reg_no}</span> — {f.error}
              </li>
            ))}
          </ul>
          {run.failed > run.failures.length && (
            <p className="es-muted">
              and {N.format(run.failed - run.failures.length)} more. They are still pending, so the
              next batch tries them again.
            </p>
          )}
        </details>
      )}
    </Card>
  )
}

function Figures({ data }: { data: EvaluateOut }) {
  const { counts } = data
  const blocked = counts.no_paper + counts.duplicate
  const pending = counts.pending + counts.stale
  const share = Math.round((counts.scored / counts.entries) * 100)
  return (
    <dl className="es-reconcile__figures es-evalFigures" role="group" aria-label="Marking so far">
      <Figure label="Total entries" value={counts.entries} />
      <Figure label="Marked" value={counts.scored} note={`${share}%`} tone="good" />
      <Figure label="Pending" value={pending} tone={pending > 0 ? 'warn' : undefined} />
      <Figure label="Waiting" value={counts.waiting} />
      <Figure label="Can't be marked" value={blocked} tone={blocked > 0 ? 'bad' : undefined} />
    </dl>
  )
}

function Figure({
  label,
  value,
  note,
  tone,
}: {
  label: string
  value: number
  note?: string
  tone?: 'good' | 'warn' | 'bad' | undefined
}) {
  return (
    <div className="es-reconcile__figure" data-tone={tone}>
      <dt>{label}</dt>
      <dd>
        {N.format(value)}
        {note && <span className="es-reconcile__note">{note}</span>}
      </dd>
    </div>
  )
}

function Blocked({ data, evaluationId }: { data: EvaluateOut; evaluationId: string }) {
  const { counts } = data
  if (counts.no_paper + counts.duplicate === 0) return null
  return (
    <Card className="es-reconcile__attention">
      <h2 className="es-panelHeading">Put these right first</h2>
      <ul>
        {counts.no_paper > 0 && (
          <li>
            {plural(counts.no_paper, 'submission is', 'submissions are')} from{' '}
            {data.unmarked_classes.join(', ')}, which{' '}
            {data.unmarked_classes.length === 1 ? 'has' : 'have'} no section —{' '}
            <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/setup`}>
              add {data.unmarked_classes.length === 1 ? 'it' : 'them'} in Setup
            </Link>
            .
          </li>
        )}
        {counts.duplicate > 0 && (
          <li>
            {plural(counts.duplicate, 'submission belongs', 'submissions belong')} to students with
            more than one —{' '}
            <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/entries?kind=duplicate`}>
              keep one in Entries
            </Link>
            .
          </li>
        )}
      </ul>
    </Card>
  )
}

const TABS: { key: EntryState | null; label: string }[] = [
  { key: null, label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'scored', label: 'Marked' },
  { key: 'stale', label: 'To re-mark' },
  { key: 'no_paper', label: 'No section' },
  { key: 'duplicate', label: 'Two submissions' },
]

const FIRST: EntryQuery = {
  q: '',
  state: null,
  section: null,
  region: null,
  school: null,
  coordinator: null,
  sort: 'name',
  page: 1,
  pageSize: 25,
}

/** The coordinator select's "everyone" value: "" already means "no coordinator". */
const EVERYONE = '\u0000'

/** What a person did on Human check, said under the row's state. */
const DECIDED: Record<string, string> = {
  accepted: 'Accepted on Human check',
  changed: 'Changed on Human check',
  flagged: 'Flagged on Human check',
  confirmed: 'Confirmed on Human check',
}

/** Marked, and not yet decided on in Human check: its marks may be removed. */
const removable = (row: EntryScoreOut) =>
  (row.state === 'scored' || row.state === 'stale') && !row.checked

function CheckAStudent({
  data,
  evaluationId,
  mayRun,
  live,
}: {
  data: EvaluateOut
  evaluationId: string
  mayRun: boolean
  live: boolean
}) {
  // Global search opens a student here with ?q=<reg no>&entry=<id>.
  const [params] = useSearchParams()
  const [query, setQuery] = useState<EntryQuery>(() => ({ ...FIRST, q: params.get('q') ?? '' }))
  const [opened, setOpened] = useState<Opened | null>(null)
  const [marks, setMarks] = useState<string | null>(null)
  const [wanted, setWanted] = useState(params.get('entry'))
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(new Map())
  const [confirming, setConfirming] = useState<ReadonlyMap<string, string> | null>(null)
  const [revaluing, setRevaluing] = useState<ReadonlyMap<string, string> | null>(null)
  // Pages of each ticked submission, for the quote: a handwriting booklet
  // costs more than a drawing.
  const [sheetsOf, setSheetsOf] = useState<ReadonlyMap<string, number>>(new Map())
  const found = useEntryScores(evaluationId, query, { live })
  const options = useEntryOptions(evaluationId).data?.data
  const { one, remove, revaluate, revaluateOne } = useEvaluateActions(evaluationId)
  const rows = found.data?.data ?? []
  const total = found.data?.meta?.total ?? 0
  const counts = data.counts
  const tabCount: Record<string, number> = {
    all: counts.entries,
    pending: counts.pending,
    waiting: counts.waiting,
    scored: counts.scored,
    stale: counts.stale,
    no_paper: counts.no_paper,
    duplicate: counts.duplicate,
  }

  const set = (change: Partial<EntryQuery>) =>
    setQuery((before) => ({ ...before, page: 1, ...change }))
  const sort = sortState(query.sort)
  const onSort = (key: string) =>
    set({ sort: entrySort(nextSort(sort, key, key === 'marks' ? 'desc' : 'asc')) })
  const filtered =
    query.q !== '' ||
    query.section !== null ||
    query.region !== null ||
    query.school !== null ||
    query.coordinator !== null

  const tickable = mayRun ? rows.filter(removable) : []
  const allTicked = tickable.length > 0 && tickable.every((row) => selected.has(row.entry_id))
  const someTicked = tickable.some((row) => selected.has(row.entry_id))
  const tick = (row: EntryScoreOut) => {
    const next = new Map(selected)
    if (next.has(row.entry_id)) next.delete(row.entry_id)
    else next.set(row.entry_id, row.student)
    setSelected(next)
    setSheetsOf((before) => new Map(before).set(row.entry_id, row.sheets))
  }
  const tickPage = () => {
    const next = new Map(selected)
    for (const row of tickable) {
      if (allTicked) next.delete(row.entry_id)
      else next.set(row.entry_id, row.student)
    }
    setSelected(next)
    setSheetsOf((before) => {
      const sheets = new Map(before)
      for (const row of tickable) sheets.set(row.entry_id, row.sheets)
      return sheets
    })
  }
  const quote = (ids: Iterable<string>) => {
    let pages = 0
    for (const id of ids) pages += sheetsOf.get(id) ?? 1
    return rupees(String(Number(data.page_usd) * pages), data.inr_per_usd)
  }

  const revaluateNow = (row: EntryScoreOut) =>
    revaluateOne.mutate(row.entry_id, {
      onSuccess: (response) => {
        const before = row.total === null ? null : mark(row.total)
        const after = mark(response.data.total)
        const of = row.out_of ? ` / ${row.out_of}` : ''
        toast.success(
          before === null || before === after
            ? `${row.student} re-evaluated strictly: ${after}${of}.`
            : `${row.student} re-evaluated strictly: ${before} → ${after}${of}.`,
        )
      },
      onError: (error) => toast.error(errorMessage(error, 'That sheet could not be re-evaluated.')),
    })

  const revaluateChosen = () => {
    if (!revaluing) return
    const ids = [...revaluing.keys()]
    revaluate.mutate(ids, {
      onSuccess: () => {
        toast.success(
          `Re-evaluating ${plural(ids.length, 'submission', 'submissions')} strictly. Each keeps its marks until the new ones arrive.`,
        )
        setSelected(new Map())
        setRevaluing(null)
      },
      onError: (error) => {
        toast.error(errorMessage(error, 'The re-evaluation could not be started.'))
        setRevaluing(null)
      },
    })
  }

  const markNow = (row: EntryScoreOut) =>
    one.mutate(row.entry_id, {
      onSuccess: (response) =>
        toast.success(
          `${row.student}: ${mark(response.data.total)}${row.out_of ? ` / ${row.out_of}` : ''}.`,
        ),
      onError: (error) => toast.error(errorMessage(error, 'That sheet could not be marked.')),
    })

  const removeNow = () => {
    if (!confirming) return
    const ids = [...confirming.keys()]
    remove.mutate(ids, {
      onSuccess: (response) => {
        const n = response.data.count
        toast.success(
          n === 0
            ? 'Those had no marks to remove.'
            : `${plural(n, 'submission is', 'submissions are')} back to Pending.`,
        )
        setSelected((before) => {
          const next = new Map(before)
          for (const id of ids) next.delete(id)
          return next
        })
        setConfirming(null)
      },
      onError: (error) => {
        toast.error(errorMessage(error, 'The marks could not be removed.'))
        setConfirming(null)
      },
    })
  }

  const open = (row: EntryScoreOut) =>
    row.state === 'scored' ? setMarks(row.entry_id) : setOpened({ kind: 'entry', id: row.entry_id })

  // Opened once its row has loaded, the way a click on the row would, so
  // marks on an older paper version open the sheet rather than a breakdown
  // that no longer applies. Adjusted during render, not in an effect.
  const asked = wanted ? rows.find((r) => r.entry_id === wanted) : undefined
  if (asked) {
    setWanted(null)
    open(asked)
  }

  const going = confirming?.size ?? 0
  const onlyName = going === 1 ? [...(confirming?.values() ?? [])][0] : undefined
  const stateOptions = (options?.regions ?? []).map((s): [string, string] => [s, s])
  const schoolOptions = (options?.schools ?? []).map((s): [string, string] => [s, s])
  // "" is "no coordinator", so "everyone" needs a value of its own.
  const coordinatorOptions = (options?.coordinators ?? []).map((c): [string, string] => [
    c,
    c || 'No coordinator',
  ])
  const sectionOptions = (options?.sections ?? []).map((s): [string, string] => [
    s.rubric_id,
    s.name,
  ])

  return (
    <Card flush className="es-stu es-evalCheck">
      <h2 className="es-evalCheck__title">Check a student</h2>
      <div className="es-stuTabs" role="tablist" aria-label="Show">
        {TABS.map((tab) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            aria-selected={query.state === tab.key}
            className="es-stuTabs__tab"
            onClick={() => set({ state: tab.key })}
          >
            {tab.label}
            <span
              className="es-stuTabs__count"
              data-warn={
                ((tab.key === 'no_paper' || tab.key === 'duplicate' || tab.key === 'stale') &&
                  (tabCount[tab.key] ?? 0) > 0) ||
                undefined
              }
            >
              {N.format(tabCount[tab.key ?? 'all'] ?? 0)}
            </span>
          </button>
        ))}
      </div>

      <div className="es-stuFilters">
        <div className="es-stuFilters__search">
          <SearchBox
            value={query.q}
            onSearch={(value) => set({ q: value })}
            placeholder="Search by name, reg no or school"
          />
        </div>
        <Choose
          label="Section"
          value={query.section ?? ''}
          onChange={(value) => set({ section: value || null })}
          options={[['', 'All sections'], ...sectionOptions]}
        />
        <Choose
          label="State"
          value={query.region ?? ''}
          onChange={(value) => set({ region: value || null })}
          options={[['', 'All states'], ...stateOptions]}
        />
        <Choose
          label="School"
          value={query.school ?? ''}
          onChange={(value) => set({ school: value || null })}
          options={[['', 'All schools'], ...schoolOptions]}
        />
        {coordinatorOptions.length > 1 && (
          <Choose
            label="Coordinator"
            value={query.coordinator ?? EVERYONE}
            onChange={(value) => set({ coordinator: value === EVERYONE ? null : value })}
            options={[[EVERYONE, 'All coordinators'], ...coordinatorOptions]}
          />
        )}
      </div>

      {mayRun && selected.size > 0 && (
        <div className="es-stuSelection">
          <p role="status">
            <strong>
              {N.format(selected.size)} {selected.size === 1 ? 'student' : 'students'} selected
            </strong>
            <button
              type="button"
              className="es-stuSelection__clear"
              onClick={() => setSelected(new Map())}
            >
              Clear
            </button>
            <span className="es-evalCheck__why">
              Re-evaluate marks them again, strictly. Remove deletes their marks and sends them back
              to Pending.
            </span>
          </p>
          <div className="es-stuSelection__actions">
            <button
              type="button"
              className="es-stuSelection__revaluate"
              disabled={live}
              title={live ? 'Wait for the batch that is marking to finish.' : undefined}
              onClick={() => setRevaluing(new Map(selected))}
            >
              Re-evaluate {N.format(selected.size)}
            </button>
            <button
              type="button"
              className="es-stuSelection__remove"
              onClick={() => setConfirming(new Map(selected))}
            >
              Remove evaluation for {N.format(selected.size)}
            </button>
          </div>
        </div>
      )}

      {found.isError ? (
        <p className="es-notice es-people__notice" role="alert">
          {errorMessage(found.error, 'The submissions could not be loaded.')}
        </p>
      ) : rows.length === 0 ? (
        <p className="es-tiles__empty es-muted">
          {found.isPending ? (
            'Loading…'
          ) : filtered ? (
            <>
              Nobody matches.{' '}
              <button
                type="button"
                className="es-linkBtn"
                onClick={() => setQuery({ ...FIRST, state: query.state })}
              >
                Clear the filters
              </button>
            </>
          ) : (
            'No submission here.'
          )}
        </p>
      ) : (
        <div className="es-stuTable__wrap">
          <table className="es-stuTable es-evalTable">
            <thead>
              <tr>
                {mayRun && (
                  <th scope="col" className="es-stuTable__tick">
                    <TickAll
                      checked={allTicked}
                      mixed={someTicked && !allTicked}
                      disabled={tickable.length === 0}
                      onChange={tickPage}
                    />
                  </th>
                )}
                <SortHeader sortKey="name" sort={sort} onSort={onSort}>
                  Student
                </SortHeader>
                <SortHeader sortKey="section" sort={sort} onSort={onSort}>
                  Section
                </SortHeader>
                <SortHeader sortKey="state" sort={sort} onSort={onSort}>
                  State
                </SortHeader>
                <SortHeader sortKey="marks" sort={sort} onSort={onSort} className="es-evalTable__n">
                  Marks
                </SortHeader>
                <th scope="col">
                  <span className="es-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const shown = STATE[row.state]
                const markable = row.state === 'pending' || row.state === 'stale'
                const ticked = selected.has(row.entry_id)
                const why = row.checked
                  ? 'Checked on Human check: change the marks there.'
                  : 'Not marked yet.'
                return (
                  <tr key={row.entry_id} data-selected={ticked || undefined}>
                    {mayRun && (
                      <td className="es-stuTable__tick">
                        <input
                          type="checkbox"
                          checked={ticked}
                          onChange={() => tick(row)}
                          disabled={!removable(row)}
                          title={removable(row) ? undefined : why}
                          aria-label={`Select ${row.student}`}
                        />
                      </td>
                    )}
                    <td>
                      <button type="button" className="es-evalTable__who" onClick={() => open(row)}>
                        <span className="es-stuTable__name">{row.student}</span>
                        <span className="es-stuTable__sub">
                          <span className="es-mono">{row.reg_no}</span> · {row.class_label} ·{' '}
                          {row.school}
                        </span>
                      </button>
                    </td>
                    <td className="es-stuTable__class">
                      {row.paper ?? <span className="es-muted">None</span>}
                    </td>
                    <td>
                      <span className="es-stuSheet" data-tone={shown.tone}>
                        {shown.label}
                      </span>
                      {row.flags.map((flag) => (
                        <span key={flag} className="es-evalTable__flag">
                          {FLAGS[flag] ?? flag}
                        </span>
                      ))}
                      {row.checked && (
                        <span
                          className="es-evalTable__decided"
                          title="A person decided on these marks, so Re-evaluate and Remove are off. Change them on Human check."
                        >
                          {DECIDED[row.decision ?? ''] ?? 'Checked on Human check'}
                        </span>
                      )}
                    </td>
                    <td className="es-evalTable__n">
                      {row.total === null ? (
                        <span className="es-muted">Not marked</span>
                      ) : (
                        <>
                          <strong>{mark(row.total)}</strong>
                          {row.out_of !== null && <span className="es-muted"> / {row.out_of}</span>}
                          {row.state === 'stale' && row.marked_version !== null && (
                            <span className="es-muted es-evaluate__version">
                              {' '}
                              v{row.marked_version}
                            </span>
                          )}
                        </>
                      )}
                    </td>
                    <td className="es-stuTable__actions">
                      {mayRun && removable(row) && (
                        <button
                          type="button"
                          className="es-stuAction"
                          disabled={
                            live ||
                            (revaluateOne.isPending && revaluateOne.variables === row.entry_id)
                          }
                          title="Mark this sheet again now, strictly"
                          onClick={() => revaluateNow(row)}
                        >
                          {revaluateOne.isPending && revaluateOne.variables === row.entry_id
                            ? 'Re-evaluating…'
                            : 'Re-evaluate'}
                        </button>
                      )}
                      {mayRun && removable(row) && (
                        <button
                          type="button"
                          className="es-stuAction es-stuAction--danger"
                          onClick={() => setConfirming(new Map([[row.entry_id, row.student]]))}
                        >
                          Remove
                        </button>
                      )}
                      {mayRun && markable && (
                        <button
                          type="button"
                          className="es-stuAction"
                          disabled={live || (one.isPending && one.variables === row.entry_id)}
                          onClick={() => markNow(row)}
                        >
                          {one.isPending && one.variables === row.entry_id
                            ? 'Marking…'
                            : row.state === 'stale'
                              ? 'Re-mark'
                              : 'Evaluate'}
                        </button>
                      )}
                      <button type="button" className="es-stuAction" onClick={() => open(row)}>
                        View ›
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 && (
        <Pager
          className="es-evalCheck__pager"
          page={query.page}
          pageSize={query.pageSize}
          total={total}
          itemLabel="submissions"
          onPageChange={(page) => setQuery((before) => ({ ...before, page }))}
          pageSizes={PAGE_SIZES}
          onPageSizeChange={(pageSize) => set({ pageSize })}
        />
      )}

      <ConfirmModal
        open={confirming !== null}
        destructive
        title={
          onlyName
            ? `Remove the evaluation of ${onlyName}?`
            : `Remove the evaluation of ${N.format(going)} students?`
        }
        message={
          <>
            Their marks are deleted and they go back to Pending, ready to be marked again. The next
            batch marks them afresh, at the usual cost.
          </>
        }
        confirmLabel={
          going === 1 ? 'Remove evaluation' : `Remove evaluation for ${N.format(going)}`
        }
        loading={remove.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={removeNow}
      />

      <ConfirmModal
        open={revaluing !== null}
        title={
          revaluing?.size === 1
            ? `Re-evaluate ${[...revaluing.values()][0]} strictly?`
            : `Re-evaluate ${N.format(revaluing?.size ?? 0)} students strictly?`
        }
        message={
          <>
            The AI marks {revaluing?.size === 1 ? 'the sheet' : 'each sheet'} again under stricter
            rules: no benefit of the doubt, the lower mark when the work sits between two, and full
            marks only when nothing falls short. Each keeps its current marks until the new ones
            arrive. About {quote(revaluing?.keys() ?? [])}.
          </>
        }
        confirmLabel={
          revaluing?.size === 1 ? 'Re-evaluate' : `Re-evaluate ${N.format(revaluing?.size ?? 0)}`
        }
        loading={revaluate.isPending}
        onCancel={() => setRevaluing(null)}
        onConfirm={revaluateChosen}
      />

      <MarkBreakdown
        evaluationId={evaluationId}
        entryId={marks}
        onClose={() => setMarks(null)}
        onSheets={(id) => {
          setMarks(null)
          setOpened({ kind: 'entry', id })
        }}
      />

      <EntryDetail
        evaluationId={evaluationId}
        opened={opened}
        mayChange={false}
        onOpen={setOpened}
        onClose={() => setOpened(null)}
      />
    </Card>
  )
}

function Choose({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly (readonly [string, string])[]
}) {
  return (
    <SearchSelect
      label={label}
      labelHidden
      value={value}
      onChange={onChange}
      options={options.map(([v, text]) => ({ value: v, label: text }))}
      searchPlaceholder={`Search ${label.toLowerCase()}`}
      fieldClassName="es-choose"
    />
  )
}

function TickAll({
  checked,
  mixed,
  disabled,
  onChange,
}: {
  checked: boolean
  mixed: boolean
  disabled: boolean
  onChange: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed
  }, [mixed])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      aria-label="Select every marked student on this page"
    />
  )
}

/** A batch's status, as a dot and a word like the list above. */
const RUN_STATUS: Record<string, { label: string; tone: string }> = {
  done: { label: 'Completed', tone: 'marked' },
  stopped: { label: 'Stopped', tone: 'stale' },
  running: { label: 'Marking…', tone: 'waiting' },
}

function EarlierRuns({ runs, money }: { runs: readonly RunOut[]; money: (usd: string) => string }) {
  return (
    <Card flush className="es-evaluate__earlier">
      <h2 className="es-people__title es-evaluate__earlierTitle">Batches so far</h2>
      <table className="es-runs">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col">By</th>
            <th scope="col">Status</th>
            <th scope="col" className="es-runs__n">
              Marked
            </th>
            <th scope="col" className="es-runs__n">
              Not marked
            </th>
            <th scope="col" className="es-runs__n">
              Quoted
            </th>
            <th scope="col" className="es-runs__n">
              Spent
            </th>
            <th scope="col">Ended</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td>{WHEN.format(new Date(run.started_at))}</td>
              <td>{run.started_by ?? '—'}</td>
              <td>
                <span
                  className="es-stuSheet"
                  data-tone={RUN_STATUS[run.status]?.tone ?? 'pending'}
                  title={run.stop_reason ?? undefined}
                >
                  {RUN_STATUS[run.status]?.label ?? run.status}
                  {run.kind === 'stale'
                    ? ' · re-mark'
                    : run.kind === 'revaluate'
                      ? ' · re-evaluated'
                      : ''}
                </span>
              </td>
              <td className="es-runs__n">
                {N.format(run.scored)} / {N.format(run.total)}
              </td>
              <td className="es-runs__n">{N.format(run.failed)}</td>
              <td className="es-runs__n">{money(run.quoted_usd)}</td>
              <td className="es-runs__n">{money(run.cost_usd)}</td>
              <td>{run.finished_at ? WHEN.format(new Date(run.finished_at)) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}
