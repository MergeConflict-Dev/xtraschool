import type { EstimateOut } from '@extraschool/api-client'

import { rupees } from './money'

const N = new Intl.NumberFormat('en-IN')

/**
 * What the AI has cost this contest so far, and -- while anything is left
 * to mark -- what the rest should cost. Shown on the Overview and on
 * Evaluate, in rupees at the API's rate.
 */
export function SpendCards({
  spentUsd,
  toMark,
  inrPerUsd,
  standIn,
}: {
  spentUsd: string
  toMark: EstimateOut
  inrPerUsd: string
  standIn: boolean
}) {
  const spent = Number(spentUsd) > 0
  const left = toMark.entries > 0
  if (!spent && !left) return null
  return (
    <dl className="es-spend" role="group" aria-label="What the AI costs">
      <div className="es-reconcile__figure es-spend__card">
        <dt>Spent so far</dt>
        <dd>
          {rupees(spentUsd, inrPerUsd)}
          <span className="es-reconcile__note">
            {standIn ? 'stand-in marks cost nothing' : 'on AI marking, every run'}
          </span>
        </dd>
      </div>
      {left && (
        <div className="es-reconcile__figure es-spend__card" data-tone="warn">
          <dt>Estimated to finish</dt>
          <dd>
            {rupees(toMark.cost_usd, inrPerUsd)}
            <span className="es-reconcile__note">
              {N.format(toMark.entries)} {toMark.entries === 1 ? 'submission' : 'submissions'} ·{' '}
              {N.format(toMark.sheets)} {toMark.sheets === 1 ? 'page' : 'pages'} left to mark
            </span>
          </dd>
        </div>
      )}
    </dl>
  )
}
