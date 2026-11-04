import type { ReactNode } from 'react'

export type StepState = 'done' | 'current' | 'upcoming'

export interface Step {
  key: string
  label: ReactNode
  state: StepState
  /** An amber pill on the step, e.g. the number pending human check. */
  count?: number
  /** Steps ahead of the current one are usually not reachable yet. */
  disabled?: boolean
}

export interface StepStripProps {
  steps: readonly Step[]
  onStepClick?: (key: string) => void
  /** Names the sequence for a screen reader. */
  label: string
  className?: string
}

/**
 * DESIGN.md 2.4: numbered circles joined by a connector line; done = green
 * with a tick, current = indigo, future = grey; wraps on narrow screens;
 * counts as an amber pill.
 *
 * This is the spine of principle 2 -- every evaluation walks the same
 * numbered path, Overview through Audit -- so it has to answer "where am I,
 * what is behind me, what is left" at a glance, without being read.
 *
 * An ordered list rather than a row of divs: the order is the meaning, and
 * a screen reader then announces "3 of 11" by itself.
 */
export function StepStrip({ steps, onStepClick, label, className }: StepStripProps) {
  return (
    <nav aria-label={label} className={className}>
      <ol className="es-steps">
        {steps.map((step, index) => (
          <li key={step.key} className="es-steps__item" data-state={step.state}>
            <button
              type="button"
              className="es-steps__button"
              onClick={
                onStepClick
                  ? () => {
                      onStepClick(step.key)
                    }
                  : undefined
              }
              disabled={step.disabled === true || !onStepClick}
              // The one place the current step is named as such for a
              // screen reader; the indigo circle only says it visually.
              aria-current={step.state === 'current' ? 'step' : undefined}
            >
              <span className="es-steps__marker" aria-hidden="true">
                {step.state === 'done' ? '✓' : index + 1}
              </span>
              {step.label}
              {step.count !== undefined && step.count > 0 ? (
                <span className="es-steps__count">{step.count}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  )
}

/**
 * The eleven steps every evaluation follows, from DESIGN.md principle 2.
 *
 * Exported so the portal does not retype them and drift: the strip is only
 * useful if it is the same strip on every screen.
 */
export const EVALUATION_STEPS = [
  'Overview',
  'Setup',
  'Students',
  'Barcodes',
  'Entries',
  'Reconcile',
  'Evaluate',
  'Human check',
  'Results',
  'Merged report',
  'Audit',
] as const

export type EvaluationStep = (typeof EVALUATION_STEPS)[number]

/**
 * Build the strip from "which step am I on", so a caller cannot produce the
 * impossible states -- two currents, or a done step after an upcoming one.
 */
export function evaluationSteps(
  currentStep: EvaluationStep,
  counts: Partial<Record<EvaluationStep, number>> = {},
): Step[] {
  const currentIndex = EVALUATION_STEPS.indexOf(currentStep)
  return EVALUATION_STEPS.map((label, index) => {
    const state: StepState =
      index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'
    const count = counts[label]
    return {
      key: label,
      label,
      state,
      ...(count !== undefined ? { count } : {}),
      disabled: state === 'upcoming',
    }
  })
}
