import type { ReviewOut } from '@extraschool/api-client'
import { Button, SlideOver } from '@extraschool/ui'
import { Link } from 'react-router'

import { errorMessage } from '../api/client'
import { useReview } from './useHumanCheck'

const mark = (value: string) => String(Number(value))
const ORDINAL = new Intl.PluralRules('en-IN', { type: 'ordinal' })
const SUFFIX: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' }
export const ordinal = (n: number) => `${n}${SUFFIX[ORDINAL.select(n)] ?? 'th'}`

const CHECK: Record<ReviewOut['card']['status'], string> = {
  to_check: 'To check on Human check',
  checked: 'Checked',
  flagged: 'Flagged for the organiser',
  confirmed: 'Confirmed',
  outside: 'Not picked for the human check',
}

/**
 * The marks of one marked submission, criterion by criterion: what the AI
 * gave for each and why, its note on the whole sheet, and how sure it was.
 * Opened from "Check a student" on Evaluate.
 */
export function MarkBreakdown({
  evaluationId,
  entryId,
  onClose,
  onSheets,
}: {
  evaluationId: string
  entryId: string | null
  onClose: () => void
  /** Opens the sheets themselves. */
  onSheets: (entryId: string) => void
}) {
  const review = useReview(evaluationId, entryId)
  const data = review.data?.data
  const card = data?.card
  const changed = data ? data.criteria.some((c) => c.final_mark !== c.ai_mark) : false

  return (
    <SlideOver
      open={entryId !== null}
      onClose={onClose}
      width="wide"
      className="es-marks"
      title={card?.student ?? 'Marks'}
      description={
        card ? (
          <>
            <span className="es-mono">{card.reg_no}</span> · {card.class_label} · {card.school}
          </>
        ) : (
          'Loading…'
        )
      }
      footer={
        entryId && (
          <div className="es-marks__footer">
            <Button variant="soft" onClick={() => onSheets(entryId)}>
              See the sheets
            </Button>
            <Link
              className="es-linkBtn"
              to={`/evaluations/${evaluationId}/human-check?entry=${entryId}`}
            >
              Open in Human check ›
            </Link>
          </div>
        )
      }
    >
      {review.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(review.error, 'The marks could not be loaded.')}
        </p>
      ) : !data || !card ? (
        <p className="es-muted">Loading…</p>
      ) : (
        <>
          <div className="es-marks__total">
            <div>
              <span className="es-marks__big">
                {mark(changed ? card.final_total : card.ai_total)}
                <span className="es-marks__of"> / {card.out_of}</span>
              </span>
              <span className="es-marks__label">
                {changed ? `Final marks · the AI gave ${mark(card.ai_total)}` : 'AI marks'}
              </span>
            </div>
            <dl className="es-marks__facts">
              <div>
                <dt>AI rank</dt>
                <dd>
                  {ordinal(card.rank)} in {card.rank_in}
                </dd>
              </div>
              <div>
                <dt>Human check</dt>
                <dd>{CHECK[card.status]}</dd>
              </div>
            </dl>
          </div>

          <section className="es-marks__said" aria-label="What the AI said">
            <h3>What the AI said</h3>
            <p>{data.note || 'No note on the sheet as a whole.'}</p>
            <p className="es-marks__meta">
              {data.confidence !== null && <>Confidence {Math.round(data.confidence * 100)}% · </>}
              {data.model} · {data.paper}, version {data.version}
            </p>
          </section>

          <table className="es-marks__table">
            <caption className="es-sr-only">Marks for each criterion</caption>
            <thead>
              <tr>
                <th scope="col">Criterion</th>
                <th scope="col" className="es-marks__n">
                  Marks
                </th>
              </tr>
            </thead>
            <tbody>
              {data.criteria.map((c) => {
                const given = Number(c.final_mark)
                const share = c.max === 0 ? 0 : Math.round((given / c.max) * 100)
                return (
                  <tr key={c.key}>
                    <td>
                      <span className="es-marks__name">{c.name}</span>
                      {c.ai_reason && <span className="es-marks__reason">{c.ai_reason}</span>}
                      <span className="es-marks__bar" aria-hidden="true">
                        <span style={{ width: `${share}%` }} />
                      </span>
                    </td>
                    <td className="es-marks__n">
                      <strong>{mark(c.final_mark)}</strong>
                      <span className="es-muted"> / {c.max}</span>
                      {c.final_mark !== c.ai_mark && (
                        <span className="es-marks__was">AI: {mark(c.ai_mark)}</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          {data.reason && (
            <p className="es-marks__decision">
              <strong>Why the marks were changed:</strong> {data.reason}
            </p>
          )}
        </>
      )}
    </SlideOver>
  )
}
