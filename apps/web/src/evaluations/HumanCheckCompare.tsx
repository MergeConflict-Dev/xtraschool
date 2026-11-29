import type { CardOut, ReviewOut } from '@extraschool/api-client'
import { Button, Card, Pill, type PillTone } from '@extraschool/ui'
import { useState } from 'react'

import { errorMessage } from '../api/client'
import { useEntry } from './useEntries'
import { useReview } from './useHumanCheck'

const mark = (value: string | number) => String(Number(value))
const share = (card: CardOut) =>
  card.out_of > 0 ? Math.round((Number(card.final_total) / card.out_of) * 100) : 0

const STATUS: Record<CardOut['status'], { label: string; tone: PillTone }> = {
  to_check: { label: 'To check', tone: 'warning' },
  checked: { label: 'Checked', tone: 'success' },
  flagged: { label: 'For the organiser', tone: 'danger' },
  confirmed: { label: 'Confirmed', tone: 'neutral' },
  outside: { label: 'Not in the check', tone: 'neutral' },
}

export type Pair = [string | null, string | null]
export type Slot = 0 | 1

const LETTER = ['A', 'B'] as const

/**
 * PT-029: two submissions side by side.
 *
 * For the close calls -- who is first in a class, two sheets a mark apart --
 * the sheets and their marks sit next to each other, criterion by criterion.
 * Picking from the queue fills the side that is chosen; nothing is decided
 * here, so the one to change opens in the usual view with its marks, reason
 * and history.
 */
export function Compare({
  evaluationId,
  pair,
  slot,
  onSlot,
  onOpen,
}: {
  evaluationId: string
  pair: Pair
  slot: Slot
  onSlot: (slot: Slot) => void
  onOpen: (entryId: string) => void
}) {
  const a = useReview(evaluationId, pair[0])
  const b = useReview(evaluationId, pair[1])
  const left = a.data?.data
  const right = b.data?.data

  return (
    <section className="es-hcCmp" aria-label="Compare two submissions">
      <p className="es-hint es-hcCmp__hint">
        Click a submission in the list to put it in {LETTER[slot]}. Nothing is decided here: open
        one to change its marks.
      </p>
      <div className="es-hcCmp__panes">
        {([0, 1] as const).map((side) => (
          <Pane
            key={side}
            evaluationId={evaluationId}
            entryId={pair[side]}
            letter={LETTER[side]}
            review={side === 0 ? left : right}
            error={side === 0 ? a.error : b.error}
            active={slot === side}
            onPick={() => onSlot(side)}
            onOpen={onOpen}
          />
        ))}
      </div>
      {left && right && <Marks a={left} b={right} />}
    </section>
  )
}

function Pane({
  evaluationId,
  entryId,
  letter,
  review,
  error,
  active,
  onPick,
  onOpen,
}: {
  evaluationId: string
  entryId: string | null
  letter: (typeof LETTER)[number]
  review: ReviewOut | undefined
  error: Error | null
  active: boolean
  onPick: () => void
  onOpen: (entryId: string) => void
}) {
  if (!entryId) {
    return (
      <Card className="es-hcCmp__pane es-hcCmp__empty" data-active={active || undefined}>
        <span className="es-hcCmp__letter" aria-hidden="true">
          {letter}
        </span>
        <p className="es-muted">Pick a submission from the list for {letter}.</p>
      </Card>
    )
  }
  const card = review?.card
  return (
    <Card
      flush
      className="es-hcCmp__pane"
      data-active={active || undefined}
      role="group"
      aria-label={card ? `${letter}: ${card.student}` : letter}
    >
      <header className="es-hcCmp__head">
        <span className="es-hcCmp__letter" aria-hidden="true">
          {letter}
        </span>
        {error ? (
          <p className="es-notice" role="alert">
            {errorMessage(error, 'The marks could not be loaded.')}
          </p>
        ) : !card ? (
          <p className="es-muted">Loading…</p>
        ) : (
          <>
            <div className="es-hcCmp__who">
              <h3 className="es-hcCmp__name">{card.student}</h3>
              <p className="es-muted es-hc__meta">
                <span className="es-mono">{card.reg_no}</span> · {card.class_label} · {card.school}
              </p>
              <p className="es-hc__chips">
                <Pill tone={STATUS[card.status].tone} className="es-hc__chip">
                  {STATUS[card.status].label}
                </Pill>
                <span className="es-hc__rank">
                  AI rank #{card.rank} in {card.rank_in}
                </span>
              </p>
            </div>
            <p className="es-hcCmp__total">
              <strong>{mark(card.final_total)}</strong>
              <span className="es-muted"> / {card.out_of}</span>
              <span className="es-muted es-hcCmp__share">{share(card)}%</span>
            </p>
          </>
        )}
      </header>
      <Sheet evaluationId={evaluationId} entryId={entryId} />
      {review?.note && <p className="es-hcCmp__note">AI: {review.note}</p>}
      <div className="es-hcCmp__actions">
        <Button
          size="sm"
          variant={active ? 'primary' : 'soft'}
          aria-pressed={active}
          onClick={onPick}
        >
          {active ? `Picking ${letter} from the list` : `Pick another for ${letter}`}
        </Button>
        {card && (
          <Button size="sm" variant="ghost" onClick={() => onOpen(entryId)}>
            Open to decide
          </Button>
        )}
      </div>
    </Card>
  )
}

function Sheet({ evaluationId, entryId }: { evaluationId: string; entryId: string }) {
  const entry = useEntry(evaluationId, entryId)
  const pages = entry.data?.data.pages ?? []
  const [page, setPage] = useState(0)
  const shown = pages[Math.min(page, pages.length - 1)]

  return (
    <>
      {pages.length > 1 && (
        <div className="es-hcCmp__bar">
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
      <div className="es-hcCmp__sheet">
        {entry.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(entry.error, 'The sheet could not be loaded.')}
          </p>
        ) : shown ? (
          <a href={shown.image_url} target="_blank" rel="noreferrer" title="Open full size">
            <img
              src={shown.image_url}
              alt={`Sheet ${page + 1} of ${entry.data?.data.student.name ?? 'the student'}`}
            />
          </a>
        ) : (
          <p className="es-muted">Loading the sheet…</p>
        )}
      </div>
    </>
  )
}

/** The two sets of marks, criterion by criterion, and who is ahead. */
function Marks({ a, b }: { a: ReviewOut; b: ReviewOut }) {
  const keys = (r: ReviewOut) => r.criteria.map((c) => c.key).join('|')
  const samePaper = a.paper === b.paper && keys(a) === keys(b)
  const marksOf = new Map(b.criteria.map((c) => [c.key, Number(c.final_mark)]))

  if (!samePaper) {
    return (
      <Card className="es-hcCmp__marks">
        <h3 className="es-panelHeading">Marks</h3>
        <p>
          A and B are on different papers ({a.paper}; {b.paper}), so their criteria differ. As a
          share of the marks, A has {share(a.card)}% and B has {share(b.card)}%.
        </p>
      </Card>
    )
  }

  const totalA = Number(a.card.final_total)
  const totalB = Number(b.card.final_total)
  const gap = Math.round(Math.abs(totalA - totalB) * 1000) / 1000
  const leader = totalA > totalB ? a.card : b.card
  const lead = (mine: number, theirs: number) => (mine > theirs ? true : undefined)

  return (
    <Card className="es-hcCmp__marks">
      <h3 className="es-panelHeading">Marks side by side</h3>
      <table className="es-hc__table es-hcCmp__table">
        <thead>
          <tr>
            <th scope="col">Criterion</th>
            <th scope="col" className="es-runs__n">
              A
            </th>
            <th scope="col" className="es-runs__n">
              B
            </th>
            <th scope="col" className="es-runs__n">
              Max
            </th>
          </tr>
        </thead>
        <tbody>
          {a.criteria.map((c) => {
            const mine = Number(c.final_mark)
            const theirs = marksOf.get(c.key) ?? 0
            return (
              <tr key={c.key}>
                <th scope="row">
                  <span className="es-hc__criterion">{c.name}</span>
                  {c.guide && <span className="es-muted es-hc__reason">{c.guide}</span>}
                </th>
                <td className="es-runs__n" data-lead={lead(mine, theirs)}>
                  {mark(mine)}
                </td>
                <td className="es-runs__n" data-lead={lead(theirs, mine)}>
                  {mark(theirs)}
                </td>
                <td className="es-runs__n es-muted">{c.max}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="es-runs__n" data-lead={lead(totalA, totalB)}>
              <strong>{mark(totalA)}</strong>
            </td>
            <td className="es-runs__n" data-lead={lead(totalB, totalA)}>
              <strong>{mark(totalB)}</strong>
            </td>
            <td className="es-runs__n es-muted">{a.card.out_of}</td>
          </tr>
        </tfoot>
      </table>
      <p className="es-hcCmp__verdict">
        {gap === 0
          ? `Level on ${mark(totalA)}. If one should be ahead, open it and change a mark, with the reason.`
          : `${leader.student} is ahead by ${mark(gap)}.`}
      </p>
    </Card>
  )
}
