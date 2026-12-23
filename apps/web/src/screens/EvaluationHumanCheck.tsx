import type {
  CardOut,
  EvaluationOut,
  HumanCheckOut,
  ReviewOut,
  RuleIn,
  TopScope,
} from '@extraschool/api-client'
import {
  Button,
  Card,
  ConfirmModal,
  Input,
  NumericInput,
  Pager,
  Pill,
  type PillTone,
  Select,
  toast,
} from '@extraschool/ui'
import { useQueryClient } from '@tanstack/react-query'
import { type MutableRefObject, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'

import { api, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { Compare, type Pair, type Slot } from '../evaluations/HumanCheckCompare'
import { ordinal } from '../evaluations/MarkBreakdown'
import { ENTRIES_KEY, useEntry } from '../evaluations/useEntries'
import { useEntryOptions } from '../evaluations/useEvaluate'
import {
  type QueueQuery,
  type Show,
  type Sort,
  type Why,
  useHumanCheck,
  useHumanCheckActions,
  useQueue,
  useReview,
} from '../evaluations/useHumanCheck'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const PAGE_SIZE = 24

const mark = (value: string | number) => String(Number(value))
const plural = (n: number, one: string, many: string) => `${N.format(n)} ${n === 1 ? one : many}`

const FLAGS: Record<string, string> = {
  blank: 'Blank',
  off_theme: 'Off theme',
  incomplete: 'Incomplete',
  poor_scan: 'Poor scan',
  not_original: 'Not original',
}

const STATUS: Record<CardOut['status'], { label: string; tone: PillTone }> = {
  to_check: { label: 'To check', tone: 'warning' },
  checked: { label: 'Checked', tone: 'success' },
  flagged: { label: 'For the organiser', tone: 'danger' },
  confirmed: { label: 'Confirmed', tone: 'neutral' },
  outside: { label: 'Not in the check', tone: 'neutral' },
}

const SCOPE: Record<TopScope, string> = {
  class: 'each class',
  state: 'each state',
  overall: 'the whole contest',
}

const ACTIONS: Record<string, string> = {
  accepted: 'Accepted the AI marks',
  changed: 'Changed the marks',
  flagged: 'Flagged for the organiser',
  confirmed: 'Confirmed with the rest',
}

/**
 * PT-025. A person looks at the marks that matter most.
 *
 * The rule picks the slice -- the top of each class, what the AI flagged, a
 * sample -- and the screen walks through it: the queue on the left, the
 * sheet in the middle, the marks on the right. Accept the AI's marks, change
 * them with a reason, or flag the sheet for the organiser; keys A, N, P, F.
 * Compare (PT-029) puts two side by side for the close calls.
 */
/** The coordinator select's "everyone" value: "" already means "no coordinator". */
const EVERYONE = '\u0000'

export function EvaluationHumanCheck() {
  const { evaluationId = '' } = useParams()
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Human check"
      title="Human check"
      lede="Look at the marks that matter most, and put right what the AI got wrong."
    >
      {(contest) => <Body contest={contest} />}
    </ContestPage>
  )
}

function Body({ contest }: { contest: EvaluationOut }) {
  const { role } = useCurrentSession()
  const open = contest.status === 'open'
  const mayCheck = open && (role === 'admin' || role === 'organiser' || role === 'evaluator')
  const mayRule = open && (role === 'admin' || role === 'organiser')
  const found = useHumanCheck(contest.id)
  const data = found.data?.data

  if (found.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(found.error, 'The human check could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  if (data.summary.marked === 0) {
    return (
      <Card>
        <p className="es-muted">
          Nothing is marked yet. Mark the sheets on{' '}
          <Link className="es-linkBtn" to={`/evaluations/${contest.id}/evaluate`}>
            Evaluate
          </Link>{' '}
          first; the ones to check then appear here.
        </p>
      </Card>
    )
  }

  return (
    <>
      <Progress data={data} evaluationId={contest.id} mayCheck={mayCheck} />
      <RuleCard data={data} evaluationId={contest.id} mayRule={mayRule} />
      <Workspace evaluationId={contest.id} data={data} mayCheck={mayCheck} />
    </>
  )
}

// -------------------------------------------------------------------- rule

function describeRule(rule: RuleIn): string {
  const parts: string[] = []
  if (rule.top_n > 0) parts.push(`the top ${N.format(rule.top_n)} in ${SCOPE[rule.top_scope]}`)
  if (rule.include_flagged) parts.push('everything the AI flagged')
  if (rule.sample_pct > 0) parts.push(`a ${rule.sample_pct}% sample of the rest`)
  if (parts.length === 0) return 'nobody. Every mark is the AI’s.'
  const last = parts.pop()
  return `${parts.length ? `${parts.join(', ')} and ${last}` : last}.`
}

function RuleCard({
  data,
  evaluationId,
  mayRule,
}: {
  data: HumanCheckOut
  evaluationId: string
  mayRule: boolean
}) {
  const [editing, setEditing] = useState(false)
  const { setRule } = useHumanCheckActions(evaluationId)
  const [draft, setDraft] = useState({
    top_n: String(data.rule.top_n),
    top_scope: data.rule.top_scope,
    include_flagged: data.rule.include_flagged,
    sample_pct: String(data.rule.sample_pct),
  })

  const begin = () => {
    setDraft({
      top_n: String(data.rule.top_n),
      top_scope: data.rule.top_scope,
      include_flagged: data.rule.include_flagged,
      sample_pct: String(data.rule.sample_pct),
    })
    setEditing(true)
  }
  const save = () =>
    setRule.mutate(
      {
        top_n: Number(draft.top_n || 0),
        top_scope: draft.top_scope,
        include_flagged: draft.include_flagged,
        sample_pct: Number(draft.sample_pct || 0),
      },
      {
        onSuccess: () => {
          setEditing(false)
          toast.success('The rule is saved. The queue now follows it.')
        },
        onError: (error) => toast.error(errorMessage(error, 'The rule could not be saved.')),
      },
    )

  return (
    <Card className="es-hc__rule">
      <div className="es-hc__ruleHead">
        <p className="es-hc__ruleLine">
          <strong>Who gets checked:</strong> {describeRule(data.rule)}
        </p>
        {mayRule && !editing && (
          <Button size="sm" variant="soft" onClick={begin}>
            Change
          </Button>
        )}
      </div>
      {editing && (
        <div className="es-hc__ruleForm">
          <NumericInput
            label="Top"
            compact
            value={draft.top_n}
            onValueChange={(top_n) => setDraft((d) => ({ ...d, top_n }))}
            min={0}
            max={1000}
            decimals={0}
            fieldClassName="es-hc__ruleN"
          />
          <Select
            label="In"
            value={draft.top_scope}
            onChange={(event) =>
              setDraft((d) => ({ ...d, top_scope: event.target.value as TopScope }))
            }
          >
            <option value="class">Each class</option>
            <option value="state">Each state</option>
            <option value="overall">The whole contest</option>
          </Select>
          <NumericInput
            label="Sample of the rest (%)"
            compact
            value={draft.sample_pct}
            onValueChange={(sample_pct) => setDraft((d) => ({ ...d, sample_pct }))}
            min={0}
            max={100}
            decimals={0}
            fieldClassName="es-hc__ruleN"
          />
          <label className="es-hc__check">
            <input
              type="checkbox"
              checked={draft.include_flagged}
              onChange={(event) =>
                setDraft((d) => ({ ...d, include_flagged: event.target.checked }))
              }
            />
            Everything the AI flagged
          </label>
          <div className="es-hc__ruleButtons">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" loading={setRule.isPending} onClick={save}>
              Save rule
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- progress

function Progress({
  data,
  evaluationId,
  mayCheck,
}: {
  data: HumanCheckOut
  evaluationId: string
  mayCheck: boolean
}) {
  const { summary } = data
  const [confirming, setConfirming] = useState(false)
  const { confirmRest } = useHumanCheckActions(evaluationId)
  const looked = summary.checked + summary.flagged
  const share = summary.in_check === 0 ? 100 : Math.round((looked / summary.in_check) * 100)

  return (
    <>
      <div className="es-hc__progress">
        <dl className="es-hc__figures">
          <div>
            <dt>In the check</dt>
            <dd>{N.format(summary.in_check)}</dd>
          </div>
          <div data-tone={summary.to_check > 0 ? 'warn' : undefined}>
            <dt>To check</dt>
            <dd>{N.format(summary.to_check)}</dd>
          </div>
          <div data-tone="good">
            <dt>Checked</dt>
            <dd>{N.format(summary.checked)}</dd>
          </div>
          <div data-tone={summary.flagged > 0 ? 'bad' : undefined}>
            <dt>For the organiser</dt>
            <dd>{N.format(summary.flagged)}</dd>
          </div>
        </dl>
        <div className="es-hc__bar">
          <div
            className="es-hc__barTrack"
            role="progressbar"
            aria-label="Checked so far"
            aria-valuemin={0}
            aria-valuemax={summary.in_check}
            aria-valuenow={looked}
          >
            <span style={{ width: `${share}%` }} />
          </div>
          <span className="es-hc__barLabel">{share}% checked</span>
        </div>
        <div className="es-hc__rest">
          <p className="es-muted">
            {summary.outside > 0
              ? `${plural(summary.outside, 'marked submission is', 'marked submissions are')} outside the check.`
              : summary.confirmed > 0
                ? `The ${plural(summary.confirmed, 'submission', 'submissions')} outside the check ${summary.confirmed === 1 ? 'is' : 'are'} confirmed.`
                : 'Every marked submission is in the check.'}
            {summary.not_marked > 0 &&
              ` ${plural(summary.not_marked, 'submission is', 'submissions are')} not marked yet, so not in the check.`}
          </p>
          {mayCheck && summary.outside > 0 && (
            <Button size="sm" variant="soft" onClick={() => setConfirming(true)}>
              Confirm AI marks · {N.format(summary.outside)}
            </Button>
          )}
        </div>
      </div>
      <ConfirmModal
        open={confirming}
        title={`Confirm the AI's marks on ${plural(summary.outside, 'submission', 'submissions')}?`}
        message="These are outside the check: nobody will look at them. Their marks go into the results as the AI gave them, and the history records that you confirmed them in one go."
        confirmLabel={`Confirm ${N.format(summary.outside)}`}
        loading={confirmRest.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          confirmRest.mutate(undefined, {
            onSuccess: (response) => {
              setConfirming(false)
              toast.success(
                `Confirmed ${plural(response.data.count, 'submission', 'submissions')}.`,
              )
            },
            onError: (error) => {
              setConfirming(false)
              toast.error(errorMessage(error, 'The marks could not be confirmed.'))
            },
          })
        }
      />
    </>
  )
}

// --------------------------------------------------------------- workspace

const SHOWS: { key: Show; label: string; count: (s: HumanCheckOut['summary']) => number }[] = [
  { key: 'to_check', label: 'To check', count: (s) => s.to_check },
  { key: 'flagged', label: 'For the organiser', count: (s) => s.flagged },
  { key: 'checked', label: 'Checked', count: (s) => s.checked },
  { key: 'all', label: 'All', count: (s) => s.to_check + s.flagged + s.checked },
]

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable
}

function Workspace({
  evaluationId,
  data,
  mayCheck,
}: {
  evaluationId: string
  data: HumanCheckOut
  mayCheck: boolean
}) {
  // Results opens a sheet here with ?entry=: show it, whatever its state.
  const [params, setParams] = useSearchParams()
  const asked = params.get('entry')
  // Evaluate's "Check this batch" opens it with ?run=: that batch only.
  const batch = params.get('run')
  const [query, setQuery] = useState<QueueQuery>({
    show: asked ? 'all' : 'to_check',
    why: null,
    q: '',
    sort: 'score',
    page: 1,
    run: batch,
    coordinator: null,
  })
  const queue = useQueue(evaluationId, query)
  const coordinators = useEntryOptions(evaluationId).data?.data.coordinators ?? []
  const cards = useMemo(() => queue.data?.data ?? [], [queue.data])
  const total = queue.data?.meta?.total ?? 0
  const [picked, setSelected] = useState<string | null>(asked)
  const [view, setView] = useState<'one' | 'compare'>('one')
  const [pair, setPair] = useState<Pair>([null, null])
  const [slot, setSlot] = useState<Slot>(1)
  const [acceptingAll, setAcceptingAll] = useState(false)
  const { acceptAll } = useHumanCheckActions(evaluationId)
  const flagRef = useRef<HTMLTextAreaElement>(null)
  const acceptRef = useRef<() => void>(() => {})

  // The first card when nothing has been picked on this page or filter.
  const selected = picked ?? cards[0]?.entry_id ?? null

  const index = cards.findIndex((c) => c.entry_id === selected)
  const step = (by: 1 | -1) => {
    const next = cards[(index === -1 ? 0 : index) + by]
    if (next) setSelected(next.entry_id)
    else if (by === 1 && query.page * PAGE_SIZE < total) {
      setQuery((q) => ({ ...q, page: q.page + 1 }))
      setSelected(null)
    } else if (by === -1 && query.page > 1) {
      setQuery((q) => ({ ...q, page: q.page - 1 }))
      setSelected(null)
    }
  }
  /** After a decision: the next card, which is still in the list until it refetches. */
  const advance = () => {
    const next = cards[index + 1] ?? cards[index - 1]
    if (next) setSelected(next.entry_id)
  }

  // Prefetch the next sheet so moving on does not wait on it.
  const queryClient = useQueryClient()
  const upcoming = cards[index + 1]?.entry_id
  useEffect(() => {
    if (!upcoming) return
    void queryClient
      .fetchQuery({
        queryKey: [...ENTRIES_KEY, evaluationId, 'entry', upcoming] as const,
        queryFn: () => api.evaluation.getEntry({ evaluationId, entryId: upcoming }),
        staleTime: 60_000,
      })
      .then((response) => {
        const first = response.data.pages[0]
        if (first) new Image().src = first.image_url
      })
      .catch(() => {})
  }, [upcoming, evaluationId, queryClient])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (view === 'compare') return
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return
      const key = event.key.toLowerCase()
      if (key === 'n') step(1)
      else if (key === 'p') step(-1)
      else if (key === 'a' && mayCheck) acceptRef.current()
      else if (key === 'f' && mayCheck) {
        event.preventDefault()
        flagRef.current?.focus()
      } else return
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const set = (patch: Partial<QueueQuery>) => {
    setQuery((q) => ({ ...q, page: 1, ...patch }))
    setSelected(null)
  }

  /** Into Compare with the open submission and the one after it. */
  const startCompare = () => {
    const next = cards[index + 1] ?? cards[index - 1]
    setPair([selected, next?.entry_id ?? null])
    setSlot(1)
    setView('compare')
  }
  /** A card from the queue fills the chosen side; on the other side already, the two swap. */
  const pick = (entryId: string) => {
    if (view === 'one') {
      setSelected(entryId)
      return
    }
    setPair((current) => {
      const next: Pair = [...current]
      const other = slot === 0 ? 1 : 0
      if (next[other] === entryId) next[other] = next[slot]
      next[slot] = entryId
      return next
    })
  }
  const openOne = (entryId: string) => {
    setSelected(entryId)
    setView('one')
  }

  return (
    <>
      {query.run && (
        <p className="es-hc__batch" role="status">
          <span>
            <strong>One batch.</strong> Showing the picks for the human check among the submissions
            that batch marked.
          </span>
          <button
            type="button"
            className="es-linkBtn"
            onClick={() => {
              set({ run: null })
              setParams(
                (before) => {
                  const next = new URLSearchParams(before)
                  next.delete('run')
                  return next
                },
                { replace: true },
              )
            }}
          >
            Show every batch
          </button>
        </p>
      )}
      <div className="es-hc__modeBar">
        <div className="es-viewSwitch es-hc__modes" role="tablist" aria-label="View">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'one'}
            onClick={() => setView('one')}
          >
            One at a time
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'compare'}
            onClick={() => {
              if (view !== 'compare') startCompare()
            }}
          >
            Compare two
          </button>
        </div>
        <div className="es-hc__modeSide">
          <span className="es-muted">
            <strong>{N.format(data.summary.to_check)}</strong> still to check
          </span>
          {mayCheck && data.summary.acceptable > 0 && (
            <Button
              size="sm"
              variant="primary"
              className="es-hc__acceptAll"
              onClick={() => setAcceptingAll(true)}
            >
              ✓ Accept AI marks for all
            </Button>
          )}
        </div>
      </div>
      <div className="es-hc" data-view={view}>
        <Card flush className="es-hc__queue">
          <div className="es-hc__queueTools">
            <div className="es-people__search es-hc__search">
              <SearchBox
                value={query.q}
                onSearch={(q) => set({ q })}
                placeholder="Name, reg no or school"
              />
            </div>
            <div className="es-hc__selects">
              <Select
                label="Show"
                labelHidden
                value={query.show}
                onChange={(event) => set({ show: event.target.value as Show })}
              >
                {SHOWS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label} ({N.format(s.count(data.summary))})
                  </option>
                ))}
              </Select>
              <Select
                label="Why"
                labelHidden
                value={query.why ?? ''}
                onChange={(event) => set({ why: (event.target.value || null) as Why | null })}
              >
                <option value="">Any reason</option>
                <option value="top">Top of {SCOPE[data.rule.top_scope]}</option>
                <option value="ai_flag">Flagged by the AI</option>
                <option value="sample">Sample</option>
              </Select>
              <Select
                label="Sort"
                labelHidden
                value={query.sort}
                onChange={(event) => set({ sort: event.target.value as Sort })}
              >
                <option value="score">Highest marks</option>
                <option value="name">Name</option>
                <option value="school">School</option>
              </Select>
              {coordinators.length > 1 && (
                <Select
                  label="Coordinator"
                  labelHidden
                  value={query.coordinator ?? EVERYONE}
                  onChange={(event) => {
                    const value = event.target.value
                    set({ coordinator: value === EVERYONE ? null : value })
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
            </div>
          </div>

          {queue.isError ? (
            <p className="es-notice" role="alert">
              {errorMessage(queue.error, 'The queue could not be loaded.')}
            </p>
          ) : cards.length === 0 ? (
            <p className="es-tiles__empty es-muted">
              {queue.isPending
                ? 'Loading…'
                : query.show === 'to_check' && !query.q && !query.why && query.coordinator === null
                  ? 'Nothing left to check.'
                  : 'No submission matches.'}
            </p>
          ) : (
            <ol className="es-hc__cards" aria-label="Submissions to check">
              {cards.map((card) => (
                <li key={card.entry_id}>
                  <QueueCard
                    card={card}
                    selected={
                      view === 'one' ? card.entry_id === selected : pair.includes(card.entry_id)
                    }
                    {...(view === 'compare' && pair.includes(card.entry_id)
                      ? { letter: pair[0] === card.entry_id ? 'A' : 'B' }
                      : {})}
                    onSelect={() => pick(card.entry_id)}
                  />
                </li>
              ))}
            </ol>
          )}
          {total > 0 && (
            <Pager
              className="es-hc__pager"
              page={query.page}
              pageSize={PAGE_SIZE}
              total={total}
              itemLabel="submissions"
              onPageChange={(page) => {
                setQuery((q) => ({ ...q, page }))
                setSelected(null)
              }}
            />
          )}
        </Card>

        {view === 'compare' ? (
          <Compare
            evaluationId={evaluationId}
            pair={pair}
            slot={slot}
            onSlot={setSlot}
            onOpen={openOne}
          />
        ) : selected ? (
          <Opened
            key={selected}
            evaluationId={evaluationId}
            entryId={selected}
            mayCheck={mayCheck}
            flagRef={flagRef}
            acceptRef={acceptRef}
            onDecided={advance}
            onStep={step}
            position={index === -1 ? null : (query.page - 1) * PAGE_SIZE + index + 1}
            total={total}
          />
        ) : (
          <Card className="es-hc__nothing">
            <p className="es-muted">Pick a submission from the list.</p>
          </Card>
        )}

        <ConfirmModal
          open={acceptingAll}
          title={`Accept the AI's marks on ${plural(data.summary.acceptable, 'submission', 'submissions')}?`}
          message="These are the ones left to check that the AI did not flag. The flagged ones stay for a person to look at. The history records this as one decision."
          confirmLabel={`Accept ${N.format(data.summary.acceptable)}`}
          loading={acceptAll.isPending}
          onCancel={() => setAcceptingAll(false)}
          onConfirm={() =>
            acceptAll.mutate(undefined, {
              onSuccess: (response) => {
                setAcceptingAll(false)
                setSelected(null)
                toast.success(
                  `Accepted ${plural(response.data.count, 'submission', 'submissions')}.`,
                )
              },
              onError: (error) => {
                setAcceptingAll(false)
                toast.error(errorMessage(error, 'The marks could not be accepted.'))
              },
            })
          }
        />
      </div>
    </>
  )
}

/** Why it is in the check besides its rank, which the panel says in words. */
function WhyChips({ card }: { card: CardOut }) {
  return (
    <>
      {card.why.includes('ai_flag') &&
        card.ai_flags.map((flag) => (
          <Pill key={flag} tone="danger" className="es-hc__chip">
            AI: {FLAGS[flag] ?? flag}
          </Pill>
        ))}
      {card.why.includes('sample') && (
        <Pill tone="neutral" className="es-hc__chip">
          Sample
        </Pill>
      )}
    </>
  )
}

function QueueCard({
  card,
  selected,
  letter,
  onSelect,
}: {
  card: CardOut
  selected: boolean
  /** In Compare, which side the card is on. */
  letter?: 'A' | 'B'
  onSelect: () => void
}) {
  const status = STATUS[card.status]
  const changed = Number(card.final_total) !== Number(card.ai_total)
  return (
    <button
      type="button"
      className="es-hc__card"
      aria-current={selected || undefined}
      onClick={onSelect}
    >
      <span className="es-hc__cardTop">
        <span className="es-hc__name">
          {letter && (
            <span className="es-hcCmp__letter es-hcCmp__letter--sm">
              <span className="es-sr-only">Compared as </span>
              {letter}
            </span>
          )}
          {card.student}
        </span>
        <span className="es-hc__marks">
          {mark(card.final_total)}
          <span className="es-muted"> / {card.out_of}</span>
        </span>
      </span>
      <span className="es-muted es-hc__meta">
        <span className="es-mono">{card.reg_no}</span> · {card.class_label} · {card.school}
      </span>
      <span className="es-hc__line">
        <span className="es-hc__state" data-status={card.status}>
          {status.label}
        </span>
        {card.why.includes('top') && (
          <span>
            {ordinal(card.rank)} in {card.rank_in}
          </span>
        )}
        {card.why.includes('ai_flag') &&
          card.ai_flags.map((flag) => (
            <span key={flag} className="es-hc__aiFlag">
              AI: {FLAGS[flag] ?? flag}
            </span>
          ))}
        {card.why.includes('sample') && <span>Sample</span>}
        {changed && <span className="es-hc__changed">AI gave {mark(card.ai_total)}</span>}
      </span>
    </button>
  )
}

// ------------------------------------------------------ one submission

function Opened({
  evaluationId,
  entryId,
  mayCheck,
  flagRef,
  acceptRef,
  onDecided,
  onStep,
  position,
  total,
}: {
  evaluationId: string
  entryId: string
  mayCheck: boolean
  flagRef: RefObject<HTMLTextAreaElement | null>
  acceptRef: MutableRefObject<() => void>
  onDecided: () => void
  onStep: (by: 1 | -1) => void
  position: number | null
  total: number
}) {
  const review = useReview(evaluationId, entryId)
  const found = review.data?.data
  return (
    <>
      <Stage
        evaluationId={evaluationId}
        entryId={entryId}
        onStep={onStep}
        position={position}
        total={total}
      />
      <Card className="es-hc__panel">
        {review.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(review.error, 'The marks could not be loaded.')}
          </p>
        ) : !found ? (
          <p className="es-muted">Loading…</p>
        ) : (
          <Marks
            key={found.ai_result_id}
            evaluationId={evaluationId}
            review={found}
            mayCheck={mayCheck}
            flagRef={flagRef}
            acceptRef={acceptRef}
            onDecided={onDecided}
          />
        )}
      </Card>
    </>
  )
}

const ZOOMS = [1, 1.5, 2] as const

function Stage({
  evaluationId,
  entryId,
  onStep,
  position,
  total,
}: {
  evaluationId: string
  entryId: string
  onStep: (by: 1 | -1) => void
  /** Where the open submission is in the list, counted from 1. */
  position: number | null
  total: number
}) {
  const entry = useEntry(evaluationId, entryId)
  const pages = entry.data?.data.pages ?? []
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1)
  const touch = useRef<number | null>(null)
  const shown = pages[Math.min(page, pages.length - 1)]

  return (
    <Card flush className="es-hc__stage">
      <div className="es-hc__stageBar">
        <div className="es-hc__stageNav">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Previous submission"
            disabled={position === 1}
            onClick={() => onStep(-1)}
          >
            ‹
          </Button>
          <span className="es-hc__position" aria-live="polite">
            {position === null ? '—' : N.format(position)} of {N.format(total)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Next submission"
            disabled={position === total}
            onClick={() => onStep(1)}
          >
            ›
          </Button>
        </div>
        {pages.length > 1 && (
          <div className="es-hc__pages" aria-label="Sheets">
            <Button
              size="sm"
              variant="ghost"
              aria-label="Previous sheet"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
            >
              ‹
            </Button>
            <span>
              Sheet {page + 1} of {pages.length}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Next sheet"
              disabled={page >= pages.length - 1}
              onClick={() => setPage((p) => p + 1)}
            >
              ›
            </Button>
          </div>
        )}
        <div className="es-viewSwitch es-hc__zoom" role="group" aria-label="Zoom">
          {ZOOMS.map((z) => (
            <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {z === 1 ? 'Fit' : `${z * 100}%`}
            </button>
          ))}
        </div>
      </div>
      <div
        className="es-hc__sheet"
        data-zoom={zoom}
        onTouchStart={(event) => {
          touch.current = event.touches[0]?.clientX ?? null
        }}
        onTouchEnd={(event) => {
          const start = touch.current
          const end = event.changedTouches[0]?.clientX
          touch.current = null
          if (start === null || end === undefined || zoom !== 1) return
          if (end - start > 60) onStep(-1)
          else if (start - end > 60) onStep(1)
        }}
      >
        {entry.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(entry.error, 'The sheet could not be loaded.')}
          </p>
        ) : shown ? (
          <img
            src={shown.image_url}
            alt={`Sheet ${page + 1} of ${entry.data?.data.student.name ?? 'the student'}`}
            style={zoom === 1 ? undefined : { width: `${zoom * 100}%` }}
          />
        ) : (
          <p className="es-muted">Loading the sheet…</p>
        )}
      </div>
    </Card>
  )
}

function Marks({
  evaluationId,
  review,
  mayCheck,
  flagRef,
  acceptRef,
  onDecided,
}: {
  evaluationId: string
  review: ReviewOut
  mayCheck: boolean
  flagRef: RefObject<HTMLTextAreaElement | null>
  acceptRef: MutableRefObject<() => void>
  onDecided: () => void
}) {
  const { card } = review
  const actions = useHumanCheckActions(evaluationId)
  const [marks, setMarks] = useState<Record<string, string>>(() =>
    Object.fromEntries(review.criteria.map((c) => [c.key, mark(c.final_mark)])),
  )
  const [reason, setReason] = useState(review.reason ?? '')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const finalTotal = review.criteria.reduce((sum, c) => sum + Number(marks[c.key] || 0), 0)
  const aiTotal = Number(card.ai_total)
  const differs = review.criteria.some((c) => Number(marks[c.key] || 0) !== Number(c.ai_mark))
  const edited = review.criteria.some((c) => Number(marks[c.key] || 0) !== Number(c.final_mark))
  const delta = Math.round((finalTotal - aiTotal) * 1000) / 1000
  const busy = actions.accept.isPending || actions.save.isPending || actions.flag.isPending
  const status = STATUS[card.status]

  const ids = { entryId: card.entry_id, aiResultId: review.ai_result_id }
  /**
   * Awaited rather than given callbacks: the answer refreshes this panel,
   * and a callback passed to `mutate` is dropped if the panel re-renders
   * from new data before it runs -- the toast and the move to the next
   * sheet with it.
   */
  const decide = async (run: () => Promise<unknown>, said: string, fallback: string) => {
    setProblem(null)
    try {
      await run()
      toast.success(said)
      onDecided()
    } catch (error) {
      setProblem(errorMessage(error, fallback))
    }
  }

  const accept = () => {
    if (busy) return
    void decide(
      () => actions.accept.mutateAsync(ids),
      `${card.student}: the AI's ${mark(card.ai_total)} accepted.`,
      'The marks could not be accepted.',
    )
  }
  // The key only decides what is still open: pressing A on a sheet someone
  // already changed would quietly put the AI's marks back.
  const open = card.status === 'to_check' || card.status === 'flagged'
  useEffect(() => {
    acceptRef.current = open ? accept : () => {}
  })

  const save = () => {
    if (differs && !reason.trim()) {
      setProblem("Say why your marks differ from the AI's.")
      return
    }
    void decide(
      () => actions.save.mutateAsync({ ...ids, marks, reason }),
      `${card.student}: ${mark(finalTotal)} / ${card.out_of} saved.`,
      'Your marks could not be saved.',
    )
  }

  const flag = () => {
    if (!note.trim()) {
      setProblem('Say what the organiser should look at.')
      flagRef.current?.focus()
      return
    }
    void decide(
      () => actions.flag.mutateAsync({ ...ids, note }),
      `${card.student} is flagged for the organiser.`,
      'It could not be flagged.',
    )
  }

  return (
    <div className="es-hc__marksPanel">
      <header className="es-hc__who">
        <div className="es-hc__whoText">
          <h2 className="es-hc__student">{card.student}</h2>
          <p className="es-muted es-hc__meta">
            <span className="es-mono">{card.reg_no}</span> · {card.class_label} · {card.school}
          </p>
        </div>
        <span className="es-hc__state" data-status={card.status}>
          {status.label}
        </span>
      </header>
      <p className="es-hc__chips">
        <span className="es-hc__rank">
          AI rank: {ordinal(card.rank)} in {card.rank_in}
        </span>
        <WhyChips card={card} />
      </p>

      <div className="es-hc__observation">
        <h3>What the AI said</h3>
        <p>{review.note || 'No note on the sheet as a whole.'}</p>
        <p className="es-muted">
          {review.confidence !== null && <>Confidence {Math.round(review.confidence * 100)}% · </>}
          {review.paper}, version {review.version}
        </p>
      </div>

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
          </tr>
        </thead>
        <tbody>
          {review.criteria.map((c) => (
            <tr key={c.key}>
              <th scope="row">
                <span className="es-hc__criterion">{c.name}</span>
                {c.ai_reason && <span className="es-muted es-hc__reason">AI: {c.ai_reason}</span>}
              </th>
              <td className="es-runs__n">{mark(c.ai_mark)}</td>
              <td className="es-runs__n">
                <span className="es-hc__final">
                  {mayCheck ? (
                    <NumericInput
                      label={`Final mark for ${c.name}`}
                      labelHidden
                      compact
                      value={marks[c.key] ?? ''}
                      onValueChange={(value) => setMarks((m) => ({ ...m, [c.key]: value }))}
                      min={0}
                      max={c.max}
                      decimals={1}
                      fieldClassName="es-hc__mark"
                    />
                  ) : (
                    mark(c.final_mark)
                  )}
                  <span className="es-muted es-hc__max"> / {c.max}</span>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="es-runs__n">{mark(card.ai_total)}</td>
            <td className="es-runs__n">
              <strong>{mark(finalTotal)}</strong>
              <span className="es-muted es-hc__max"> / {card.out_of}</span>
            </td>
          </tr>
        </tfoot>
      </table>
      {delta !== 0 && (
        <p className="es-hc__delta" data-up={delta > 0 || undefined}>
          {delta > 0 ? '+' : '−'}
          {mark(Math.abs(delta))} vs AI
        </p>
      )}

      {mayCheck && (
        <>
          <Input
            label="Why your marks differ"
            {...(differs ? { hint: 'Needed when your marks are not the AI’s.' } : {})}
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
          {problem && (
            <p className="es-hc__problem" role="alert">
              {problem}
            </p>
          )}
          <div className="es-hc__decide">
            <Button
              variant="primary"
              loading={actions.accept.isPending}
              disabled={busy || edited}
              onClick={accept}
            >
              Accept AI marks <kbd>A</kbd>
            </Button>
            <Button
              variant="soft"
              loading={actions.save.isPending}
              disabled={busy || !edited}
              onClick={save}
            >
              Save my marks
            </Button>
          </div>
          <details className="es-hc__flag">
            <summary>
              Flag for the organiser <kbd>F</kbd>
            </summary>
            <label className="es-sr-only" htmlFor={`flag-${card.entry_id}`}>
              What should the organiser look at?
            </label>
            <textarea
              id={`flag-${card.entry_id}`}
              ref={flagRef}
              className="es-hc__note"
              rows={2}
              maxLength={500}
              placeholder="What should the organiser look at?"
              value={note}
              onFocus={(event) => {
                const details = event.currentTarget.closest('details')
                if (details) details.open = true
              }}
              onChange={(event) => setNote(event.target.value)}
            />
            <Button
              size="sm"
              variant="danger"
              loading={actions.flag.isPending}
              disabled={busy}
              onClick={flag}
            >
              Flag it
            </Button>
          </details>
          <p className="es-hint es-hc__keys">
            Keys: <kbd>A</kbd> accept · <kbd>N</kbd> next · <kbd>P</kbd> previous · <kbd>F</kbd>{' '}
            flag
          </p>
        </>
      )}

      <History review={review} />
    </div>
  )
}

function History({ review }: { review: ReviewOut }) {
  if (review.history.length === 0) {
    return <p className="es-muted es-hc__history">Nobody has decided on these marks yet.</p>
  }
  return (
    <section className="es-hc__history" aria-label="History">
      <h3 className="es-hc__historyTitle">History</h3>
      <ol>
        {review.history.map((line, i) => (
          <li key={i}>
            <span>
              <strong>{ACTIONS[line.action] ?? line.action}</strong>
              {line.total !== null && <> — {mark(line.total)}</>}
              {line.version !== review.version && (
                <span className="es-muted"> (paper version {line.version})</span>
              )}
            </span>
            {line.reason && <span className="es-hc__said">“{line.reason}”</span>}
            <span className="es-muted">
              {line.by ?? 'Someone'} · {WHEN.format(new Date(line.at))}
              {line.bulk ? ' · in one go' : ''}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
