import { EVALUATION_STEPS, type Step } from '@extraschool/ui'

/**
 * The step strip for one contest, with the steps that exist made reachable.
 *
 * `evaluationSteps` in the UI package marks every step before the current
 * one as done, which would tick Setup and Students on the labels page when
 * neither has been built. Here a step is current, reachable or not yet
 * built -- which is the true picture.
 */
const ROUTES: Partial<Record<(typeof EVALUATION_STEPS)[number], string>> = {
  Overview: '',
  Setup: '/setup',
  Students: '/students',
  Barcodes: '/barcodes',
  Entries: '/entries',
  Reconcile: '/reconcile',
  Evaluate: '/evaluate',
  'Human check': '/human-check',
  Results: '/results',
  'Merged report': '/report',
  Audit: '/audit',
}

export function contestSteps(current: (typeof EVALUATION_STEPS)[number]): Step[] {
  return EVALUATION_STEPS.map((label) => ({
    key: label,
    label,
    state: label === current ? 'current' : 'upcoming',
    disabled: label !== current && ROUTES[label] === undefined,
  }))
}

export function contestStepPath(evaluationId: string, step: string): string | null {
  const suffix = ROUTES[step as (typeof EVALUATION_STEPS)[number]]
  return suffix === undefined ? null : `/evaluations/${evaluationId}${suffix}`
}
