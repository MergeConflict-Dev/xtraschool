import type { EntryScoreOut, EvaluateOut, EvaluationOut, RunOut } from '@extraschool/api-client'
import {
  Button,
  Card,
  ConfirmModal,
  Pager,
  Pill,
  type PillTone,
  Select,
  toast,
} from '@extraschool/ui'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { EntryDetail } from '../evaluations/EntryDetail'
import type { Opened } from '../evaluations/EntryGrid'
import {
  type EntryState,
  useEntryScores,
  useEvaluate,
  useEvaluateActions,
} from '../evaluations/useEvaluate'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const PAGE_SIZE = 24
const DEFAULT_BATCH = 100

const usd = (amount: string) => `$${Number(amount).toFixed(2)}`
const mark = (value: string) => String(Number(value))
const plural = (n: number, one: string, many: string) => `${N.format(n)} ${n === 1 ? one : many}`

const STATE: Record<EntryState, { label: string; tone: PillTone }> = {
  pending: { label: 'Waiting', tone: 'neutral' },
  scored: { label: 'Marked', tone: 'success' },
  stale: { label: 'To re-mark', tone: 'warning' },
  no_paper: { label: 'No paper', tone: 'danger' },
  duplicate: { label: 'Two submissions', tone: 'warning' },
}

const FLAGS: Record<string, string> = {
  blank: 'Blank',
  off_theme: 'Off theme',
  incomplete: 'Incomplete',
  poor_scan: 'Poor scan',
  not_original: 'Not original',
}

/**
 * PT-023. Send the sheets to the scorer, and see what is left.
 *
 * The quote comes first: what pressing the button will mark and what it will
 * cost, before anything starts. Marking goes in batches (100 by default), so
 * a season of 20,000 sheets is never one press: each batch is quoted, and
 * started, on its own.
 * Then the run's progress while it goes, what could not be marked and why,
 * and "Check a student" to find one sheet and mark it now.
 */
export function EvaluationEvaluate() {
  const { evaluationId = '' } = useParams()
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Evaluate"
      title="Evaluate"
      lede="Mark the sheets, and see what is left."
    >
      {(contest) => <Body contest={contest} />}
    </ContestPage>
  )
}

function Body({ contest }: { contest: EvaluationOut }) {
  const { role } = useCurrentSession()
  const mayRun =
    (role === 'admin' || role === 'organiser' || role === 'evaluator') && contest.status === 'open'
  const [batchSize, setBatchSize] = useState(DEFAULT_BATCH)
  const overview = useEvaluate(contest.id, batchSize)
  const actions = useEvaluateActions(contest.id)
  const [asking, setAsking] = useState<'pending' | 'stale' | null>(null)
  const data = overview.data?.data

  if (overview.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(overview.error, 'The marking could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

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
  const pending = data.pending
  const inBatches = pending.batches > 1

  const start = () => {
    const kind = asking ?? 'pending'
    actions.start.mutate(
      { kind, batchSize },
      {
        onSuccess: (response) => {
          setAsking(null)
          const done = response.data
          if (done.status === 'done') {
            toast.success(`Marked ${plural(done.scored, 'submission', 'submissions')}.`)
          }
        },
        onError: (error) => {
          setAsking(null)
          toast.error(errorMessage(error, 'The run could not be started.'))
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

      {run && <RunPanel run={run} mayStop={mayRun} actions={actions} />}

      {data.counts.stale > 0 && (
        <Card className="es-evaluate__stale" role="status">
          <div>
            <h2 className="es-panelHeading">
              {plural(data.counts.stale, 'sheet was', 'sheets were')} marked on an earlier version
              of the paper
            </h2>
            <p className="es-muted">
              Re-evaluate marks them on the current version. The earlier marks are kept.
            </p>
          </div>
          {mayRun && (
            <Button variant="soft" disabled={running} onClick={() => setAsking('stale')}>
              Re-evaluate {N.format(data.stale.next_batch.entries)}
              {data.stale.batches > 1 ? ` of ${N.format(data.counts.stale)}` : ''}
            </Button>
          )}
        </Card>
      )}

      <Figures data={data} evaluationId={contest.id} />

      <Card className="es-evaluate__quote">
        <div className="es-evaluate__quoteText">
          <h2 className="es-panelHeading">
            {pending.entries === 0
              ? 'Nothing is waiting to be marked'
              : `${plural(pending.entries, 'submission is', 'submissions are')} waiting`}
          </h2>
          {pending.entries > 0 && (
            <>
              <p className="es-muted">
                {inBatches ? 'The next batch is ' : ''}
                <strong>
                  {plural(pending.next_batch.entries, 'submission', 'submissions')}
                </strong>, {plural(pending.next_batch.sheets, 'sheet', 'sheets')}, about{' '}
                <strong>{usd(pending.next_batch.cost_usd)}</strong>
                {data.stand_in ? ' — the stand-in costs nothing' : ''}.
              </p>
              {inBatches && (
                <p className="es-muted es-evaluate__all">
                  All {N.format(pending.entries)}: {N.format(pending.batches)} batches of up to{' '}
                  {N.format(data.batch_size)}, about <strong>{usd(pending.cost_usd)}</strong> in
                  all. Each batch is quoted and started on its own.
                </p>
              )}
              {!data.stand_in && Number(pending.next_batch.cost_usd) === 0 && (
                <p className="es-notice" role="status">
                  The prices for {data.model} are not set, so this quote shows nothing to pay. Ask
                  an admin to set them before marking a large batch.
                </p>
              )}
              <p className="es-hint">A run stops itself at {usd(data.cap_usd)} spent.</p>
            </>
          )}
        </div>
        <div className="es-evaluate__quoteActions">
          {pending.entries > Math.min(...data.batch_sizes) && (
            <Select
              label="Batch size"
              fieldClassName="es-evaluate__batch"
              value={batchSize}
              onChange={(event) => setBatchSize(Number(event.target.value))}
            >
              {data.batch_sizes.map((size) => (
                <option key={size} value={size}>
                  {N.format(size)}
                </option>
              ))}
            </Select>
          )}
          {mayRun && (
            <Button
              variant="primary"
              disabled={running || pending.entries === 0}
              onClick={() => setAsking('pending')}
            >
              {inBatches
                ? `Evaluate next ${N.format(pending.next_batch.entries)}`
                : `Evaluate ${N.format(pending.entries)} pending`}
            </Button>
          )}
        </div>
      </Card>

      <CheckAStudent evaluationId={contest.id} mayRun={mayRun} live={running} />

      {data.runs.length > 1 && <EarlierRuns runs={data.runs.slice(1)} />}

      <ConfirmModal
        open={asking !== null}
        title={
          asking === 'stale'
            ? `Re-mark ${plural(batch.entries, 'submission', 'submissions')}?`
            : `Mark ${quote.batches > 1 ? 'the next ' : ''}${plural(batch.entries, 'submission', 'submissions')}?`
        }
        message={
          <>
            {plural(batch.sheets, 'sheet goes', 'sheets go')} to {data.model}, for about{' '}
            <strong>{usd(batch.cost_usd)}</strong>.
            {quote.batches > 1 &&
              ` That leaves ${plural(quote.entries - batch.entries, 'submission', 'submissions')} for later batches.`}{' '}
            You can stop the run at any point; what is marked by then stays marked.
          </>
        }
        confirmLabel={asking === 'stale' ? 'Re-evaluate' : 'Start marking'}
        loading={actions.start.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={start}
      />
    </>
  )
}

function Figures({ data, evaluationId }: { data: EvaluateOut; evaluationId: string }) {
  const { counts } = data
  const blocked = counts.no_paper + counts.duplicate
  const share = Math.round((counts.scored / counts.entries) * 100)
  return (
    <>
      <dl className="es-reconcile__figures" role="group" aria-label="Marking so far">
        <Figure label="Submissions" value={counts.entries} />
        <Figure label="Marked" value={counts.scored} note={`${share}%`} tone="good" />
        <Figure
          label="Waiting"
          value={counts.pending + counts.stale}
          tone={counts.pending + counts.stale > 0 ? 'warn' : 'good'}
        />
        <Figure label="Can't be marked yet" value={blocked} tone={blocked > 0 ? 'warn' : 'good'} />
      </dl>

      {blocked > 0 && (
        <Card className="es-reconcile__attention">
          <h2 className="es-panelHeading">Put these right first</h2>
          <ul>
            {counts.no_paper > 0 && (
              <li>
                {plural(counts.no_paper, 'submission is', 'submissions are')} from{' '}
                {data.unmarked_classes.join(', ')}, which{' '}
                {data.unmarked_classes.length === 1 ? 'sits' : 'sit'} no paper —{' '}
                <Link className="es-linkBtn" to={`/evaluations/${evaluationId}/setup`}>
                  add {data.unmarked_classes.length === 1 ? 'it' : 'them'} in Setup
                </Link>
                .
              </li>
            )}
            {counts.duplicate > 0 && (
              <li>
                {plural(counts.duplicate, 'submission belongs', 'submissions belong')} to students
                with more than one —{' '}
                <Link
                  className="es-linkBtn"
                  to={`/evaluations/${evaluationId}/entries?kind=duplicate`}
                >
                  keep one in Entries
                </Link>
                .
              </li>
            )}
          </ul>
        </Card>
      )}
    </>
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
  tone?: 'good' | 'warn'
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

function RunPanel({
  run,
  mayStop,
  actions,
}: {
  run: RunOut
  mayStop: boolean
  actions: ReturnType<typeof useEvaluateActions>
}) {
  const running = run.status === 'running'
  const reached = run.scored + run.failed
  const share = run.total === 0 ? 0 : Math.round((reached / run.total) * 100)
  const heading = run.stalled
    ? 'Marking has stopped moving'
    : running
      ? run.kind === 'stale'
        ? 'Re-marking…'
        : 'Marking…'
      : run.status === 'done'
        ? 'Last run finished'
        : 'Last run stopped'

  return (
    <Card className="es-run" data-status={run.status}>
      <div className="es-run__head">
        <div>
          <h2 className="es-panelHeading">{heading}</h2>
          <p className="es-muted es-run__who">
            {run.started_by ? `${run.started_by} · ` : ''}
            {WHEN.format(new Date(run.started_at))}
            {run.folder ? ` · ${run.folder}` : ''}
          </p>
        </div>
        {running && mayStop && (
          <Button
            variant="danger"
            size="sm"
            loading={actions.stop.isPending}
            onClick={() =>
              actions.stop.mutate(run.id, {
                onError: (error) =>
                  toast.error(errorMessage(error, 'The run could not be stopped.')),
              })
            }
          >
            Stop
          </Button>
        )}
      </div>
      <div
        className="es-run__bar"
        role="progressbar"
        aria-label="Marked so far"
        aria-valuemin={0}
        aria-valuemax={run.total}
        aria-valuenow={reached}
      >
        <span style={{ width: `${share}%` }} data-done={reached === run.total || undefined} />
      </div>
      <p className="es-run__figures" aria-live="polite">
        <strong>
          {N.format(run.scored)} of {N.format(run.total)}
        </strong>{' '}
        marked
        {run.failed > 0 && <> · {plural(run.failed, 'could not be', 'could not be')}</>}
        {Number(run.quoted_usd) > 0 && (
          <>
            {' '}
            · {usd(run.cost_usd)} spent of {usd(run.quoted_usd)} quoted
          </>
        )}
      </p>
      {run.stalled && (
        <p className="es-hint" role="status">
          Nothing has been marked since {WHEN.format(new Date(run.last_progress_at))}, so the job
          behind this run has most likely stopped.{' '}
          {mayStop
            ? 'Stop it, then press Evaluate: the sheets not marked yet carry on in the new run.'
            : 'Ask someone who can run marking to stop it and start it again.'}
        </p>
      )}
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
              and {N.format(run.failed - run.failures.length)} more. They are still waiting, so the
              next run tries them again.
            </p>
          )}
        </details>
      )}
    </Card>
  )
}

const FILTERS: { key: EntryState | null; label: string }[] = [
  { key: null, label: 'All' },
  { key: 'pending', label: 'Waiting' },
  { key: 'scored', label: 'Marked' },
  { key: 'stale', label: 'To re-mark' },
  { key: 'no_paper', label: 'No paper' },
  { key: 'duplicate', label: 'Two submissions' },
]

function CheckAStudent({
  evaluationId,
  mayRun,
  live,
}: {
  evaluationId: string
  mayRun: boolean
  live: boolean
}) {
  const [q, setQ] = useState('')
  const [state, setState] = useState<EntryState | null>(null)
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState<Opened | null>(null)
  const found = useEntryScores(evaluationId, { q, state, page }, { live })
  const { one } = useEvaluateActions(evaluationId)
  const rows = found.data?.data ?? []
  const total = found.data?.meta?.total ?? 0

  const markNow = (row: EntryScoreOut) =>
    one.mutate(row.entry_id, {
      onSuccess: (response) =>
        toast.success(
          `${row.student}: ${mark(response.data.total)}${row.out_of ? ` / ${row.out_of}` : ''}.`,
        ),
      onError: (error) => toast.error(errorMessage(error, 'That sheet could not be marked.')),
    })

  return (
    <Card flush className="es-people es-evaluate__check">
      <div className="es-people__head">
        <h2 className="es-people__title">Check a student</h2>
        <div className="es-people__tools">
          <div className="es-people__search">
            <SearchBox
              value={q}
              onSearch={(value) => {
                setQ(value)
                setPage(1)
              }}
              placeholder="Name or REG NO"
            />
          </div>
        </div>
      </div>
      <div className="es-viewSwitch es-evaluate__filters" role="tablist" aria-label="Show">
        {FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={state === f.key}
            onClick={() => {
              setState(f.key)
              setPage(1)
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {found.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(found.error, 'The submissions could not be loaded.')}
        </p>
      ) : rows.length === 0 ? (
        <p className="es-tiles__empty es-muted">
          {found.isPending ? 'Loading…' : 'No submission matches.'}
        </p>
      ) : (
        <table className="es-runs es-evaluate__table">
          <thead>
            <tr>
              <th scope="col">Student</th>
              <th scope="col">Paper</th>
              <th scope="col">State</th>
              <th scope="col" className="es-runs__n">
                Marks
              </th>
              <th scope="col">
                <span className="es-sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const shown = STATE[row.state]
              const markable = row.state === 'pending' || row.state === 'stale'
              return (
                <tr key={row.entry_id}>
                  <td>
                    <span className="es-evaluate__name">{row.student}</span>
                    <span className="es-muted es-evaluate__meta">
                      <span className="es-mono">{row.reg_no}</span> · {row.class_label}
                      <span className="es-evaluate__school"> · {row.school}</span>
                    </span>
                  </td>
                  <td>{row.paper ?? <span className="es-muted">None</span>}</td>
                  <td>
                    <Pill tone={shown.tone}>{shown.label}</Pill>
                    {row.flags.map((flag) => (
                      <Pill key={flag} tone="danger" className="es-evaluate__flag">
                        {FLAGS[flag] ?? flag}
                      </Pill>
                    ))}
                  </td>
                  <td className="es-runs__n">
                    {row.total === null ? (
                      '—'
                    ) : (
                      <>
                        {mark(row.total)}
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
                  <td className="es-evaluate__actions">
                    <button
                      type="button"
                      className="es-linkBtn"
                      onClick={() => setOpened({ kind: 'entry', id: row.entry_id })}
                    >
                      View
                    </button>
                    {mayRun && markable && (
                      <Button
                        size="sm"
                        variant="soft"
                        loading={one.isPending && one.variables === row.entry_id}
                        onClick={() => markNow(row)}
                      >
                        {row.state === 'stale' ? 'Re-mark now' : 'Evaluate now'}
                      </Button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {total > PAGE_SIZE && (
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          itemLabel="submissions"
          onPageChange={setPage}
        />
      )}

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

function EarlierRuns({ runs }: { runs: readonly RunOut[] }) {
  return (
    <Card flush className="es-evaluate__earlier">
      <h2 className="es-people__title es-evaluate__earlierTitle">Earlier runs</h2>
      <table className="es-runs">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col">By</th>
            <th scope="col">What</th>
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
              <td>{run.kind === 'stale' ? 'Re-mark' : 'Pending'}</td>
              <td className="es-runs__n">
                {N.format(run.scored)} / {N.format(run.total)}
              </td>
              <td className="es-runs__n">{N.format(run.failed)}</td>
              <td className="es-runs__n">{usd(run.quoted_usd)}</td>
              <td className="es-runs__n">{usd(run.cost_usd)}</td>
              <td>{run.status === 'done' ? 'Finished' : (run.stop_reason ?? 'Stopped')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}
