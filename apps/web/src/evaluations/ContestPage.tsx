import type { EvaluationOut } from '@extraschool/api-client'
import { EVALUATION_PHASES, type EVALUATION_STEPS, StepStrip } from '@extraschool/ui'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { contestStepPath, contestSteps } from './contestSteps'
import { useEvaluation } from './useEvaluations'

/**
 * The frame every step of a contest shares: the heading with the contest's
 * name, the step strip, and the one message for a contest that cannot be
 * opened. The screen supplies the rest, given the loaded contest.
 */
export function ContestPage({
  evaluationId,
  step,
  title,
  lede,
  actions,
  children,
}: {
  evaluationId: string
  step: (typeof EVALUATION_STEPS)[number]
  title: string
  lede: string
  /** Beside the heading; given the contest once it has loaded. */
  actions?: ReactNode | ((contest: EvaluationOut) => ReactNode)
  children: (contest: EvaluationOut) => ReactNode
}) {
  const navigate = useNavigate()
  const evaluation = useEvaluation(evaluationId)
  const contest = evaluation.data?.data
  const shown = typeof actions === 'function' ? (contest ? actions(contest) : null) : actions

  if (evaluation.isError) {
    // 403 and 404 are one fact to the person: not a contest they can open.
    const gone = ['not_found', 'forbidden'].includes(errorCode(evaluation.error) ?? '')
    return (
      <div className="es-page">
        <p className="es-notice" role="alert">
          {gone
            ? 'That contest does not exist, or you have not been given access to it.'
            : errorMessage(evaluation.error, 'The contest could not be loaded.')}{' '}
          <Link className="es-linkBtn" to="/evaluations">
            Back to the list
          </Link>
        </p>
      </div>
    )
  }

  return (
    <div className="es-page es-contest" data-module={contest?.module}>
      <header className="es-hero es-hero--plain">
        <div className="es-hero__top">
          <div>
            <h1>{title}</h1>
            <p className="es-hero__lede">
              {contest && (
                <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
                  {contest.name}
                </Link>
              )}{' '}
              · {lede}
            </p>
          </div>
          {shown && <div className="es-hero__actions es-hero__actions--end">{shown}</div>}
        </div>
      </header>

      <StepStrip
        label="Steps of this contest"
        phases={EVALUATION_PHASES}
        steps={contestSteps(step)}
        onStepClick={(clicked) => {
          const path = contestStepPath(evaluationId, clicked)
          if (path) void navigate(path)
        }}
      />

      {contest ? children(contest) : <p className="es-muted">Loading…</p>}
    </div>
  )
}
