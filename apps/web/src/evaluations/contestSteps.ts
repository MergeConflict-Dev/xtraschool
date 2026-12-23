import { EVALUATION_STEPS, type Step } from '@extraschool/ui'

/**
 * The step strip for one contest, with the steps that exist made reachable.
 *
 * Every step before the current one is ticked, as the path a contest walks:
 * the strip says where you are and what is behind you. Every step now has a
 * screen, so a step without a route is the only one left unreachable.
 */
const ROUTES: Partial<Record<(typeof EVALUATION_STEPS)[number], string>> = {
  Overview: '',
  Setup: '/setup',
  Students: '/students',
  'QR codes': '/qr-codes',
  Entries: '/entries',
  Reconcile: '/reconcile',
  Evaluate: '/evaluate',
  'Human check': '/human-check',
  'Analytical report': '/results',
  'Merged report': '/report',
  Audit: '/audit',
}

export function contestSteps(current: (typeof EVALUATION_STEPS)[number]): Step[] {
  const here = EVALUATION_STEPS.indexOf(current)
  return EVALUATION_STEPS.map((label, index) => ({
    key: label,
    label,
    state: index < here ? 'done' : index === here ? 'current' : 'upcoming',
    disabled: label !== current && ROUTES[label] === undefined,
  }))
}

export function contestStepPath(evaluationId: string, step: string): string | null {
  const suffix = ROUTES[step as (typeof EVALUATION_STEPS)[number]]
  return suffix === undefined ? null : `/evaluations/${evaluationId}${suffix}`
}
