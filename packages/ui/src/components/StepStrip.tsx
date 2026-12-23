import { type ReactNode, useId, useLayoutEffect, useRef } from 'react'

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

/** A run of steps under one heading: "Collect" over Entries and Reconcile. */
export interface StepPhase {
  label: string
  keys: readonly string[]
}

export interface StepStripProps {
  steps: readonly Step[]
  onStepClick?: (key: string) => void
  /** Names the sequence for a screen reader. */
  label: string
  /**
   * Group the steps under headings, one card for the whole path. Without
   * it, the plain numbered line.
   */
  phases?: readonly StepPhase[]
  className?: string
}

/**
 * DESIGN.md 2.4: numbered steps; done = green with a tick, current = filled,
 * future = grey; counts as an amber pill.
 *
 * This is the spine of principle 2 -- every evaluation walks the same
 * numbered path, Overview through Audit -- so it has to answer "where am I,
 * what is behind me, what is left" at a glance, without being read.
 *
 * Eleven steps on one line broke into two ragged rows with connectors
 * hanging off their ends. Given `phases`, the steps sit in four columns,
 * each under a heading bar, as circles joined by a line with the name
 * beneath -- so the line never has to wrap. A column is as wide as its
 * steps need. When the room runs out, on a phone, the strip scrolls
 * sideways inside its card with the current step scrolled into view; the
 * page itself never gets wider.
 *
 * Ordered lists rather than rows of divs: the order is the meaning. The
 * numbers run on across phases, so "Reconcile" is 6 wherever it is seen.
 */
export function StepStrip({ steps, onStepClick, label, phases, className }: StepStripProps) {
  const scroller = useRef<HTMLElement>(null)
  const current = steps.find((step) => step.state === 'current')?.key
  const idPrefix = useId()

  // On a phone the strip scrolls sideways; without this, a page deep in the
  // path opens with its own step off the edge.
  useLayoutEffect(() => {
    const box = scroller.current
    const here = box?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!box || !here || box.scrollWidth <= box.clientWidth) return
    const boxRect = box.getBoundingClientRect()
    const hereRect = here.getBoundingClientRect()
    box.scrollLeft += hereRect.left - boxRect.left - (boxRect.width - hereRect.width) / 2
  }, [current])

  const item = (step: Step) => (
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
        // The one place the current step is named as such for a screen
        // reader; the filled step only says it visually.
        aria-current={step.state === 'current' ? 'step' : undefined}
      >
        <span className="es-steps__marker" aria-hidden="true">
          {step.state === 'done' ? '✓' : steps.indexOf(step) + 1}
        </span>
        <span className="es-steps__label">{step.label}</span>
        {step.count !== undefined && step.count > 0 ? (
          <span className="es-steps__count">{step.count}</span>
        ) : null}
      </button>
    </li>
  )

  if (!phases) {
    return (
      <nav aria-label={label} className={className}>
        <ol className="es-steps">{steps.map(item)}</ol>
      </nav>
    )
  }

  const byKey = new Map(steps.map((step) => [step.key, step]))
  return (
    <nav
      ref={scroller}
      aria-label={label}
      className={['es-phases', className].filter(Boolean).join(' ')}
    >
      <ol className="es-phases__list">
        {phases.map((phase, index) => {
          const members = phase.keys.flatMap((key) => byKey.get(key) ?? [])
          if (members.length === 0) return null
          const headingId = `${idPrefix}-phase-${String(index)}`
          return (
            <li
              key={phase.label}
              className="es-phases__phase"
              data-current={members.some((step) => step.key === current) || undefined}
              // A phase is as wide as its steps need: Prepare's four take
              // twice the room of Collect's two.
              style={{ flexGrow: members.length }}
            >
              <span className="es-phases__label" id={headingId}>
                {phase.label}
              </span>
              <ol className="es-steps es-steps--line" aria-labelledby={headingId}>
                {members.map(item)}
              </ol>
            </li>
          )
        })}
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
  'QR codes',
  'Entries',
  'Reconcile',
  'Evaluate',
  'Human check',
  'Analytical report',
  'Merged report',
  'Audit',
] as const

export type EvaluationStep = (typeof EVALUATION_STEPS)[number]

/**
 * The eleven steps in the four stretches of work a contest goes through:
 * get ready, collect the sheets, mark them, publish.
 */
export const EVALUATION_PHASES: readonly StepPhase[] = [
  { label: 'Prepare', keys: ['Overview', 'Setup', 'Students', 'QR codes'] },
  { label: 'Collect', keys: ['Entries', 'Reconcile'] },
  { label: 'Mark', keys: ['Evaluate', 'Human check'] },
  { label: 'Publish', keys: ['Analytical report', 'Merged report', 'Audit'] },
] satisfies readonly { label: string; keys: readonly EvaluationStep[] }[]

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
