import type { Module } from '@extraschool/api-client'
import { useQuery } from '@tanstack/react-query'

import { api } from '../api/client'

export const MODULE_TITLE: Record<Module, string> = {
  handwriting: 'Handwriting',
  drawing: 'Drawing',
}

/**
 * What a module's contests are, in two lines: what a child hands in, and
 * what it is marked against. Shown on the module's card on the chooser and
 * at the head of its list.
 *
 * Not the theme: a drawing's theme is the brief the children were given,
 * and marking is by the class paper's rubric alone.
 */
export const MODULE_FACTS: Record<Module, { label: string; tags: string[] }[]> = {
  handwriting: [
    { label: 'A submission', tags: ['One or more sheets'] },
    { label: 'Marked on', tags: ['The class paper'] },
  ],
  drawing: [
    { label: 'A submission', tags: ['One sheet'] },
    { label: 'Marked on', tags: ['The class paper'] },
  ],
}

/** The module's own card colour: drawing is peach, handwriting mint. */
export function moduleTone(module: Module): string {
  return module === 'drawing' ? 'es-module--drawing' : 'es-module--evaluation'
}

/**
 * How many contests of a module this person may see, unfiltered. Per
 * reader: the API shows somebody only the contests they hold a grant on.
 */
export function useModuleCount(module: Module) {
  return useQuery({
    queryKey: ['evaluations', { module, limit: 1, includeTotal: true }],
    queryFn: () => api.evaluation.listEvaluations({ module, limit: 1, includeTotal: true }),
    staleTime: 60_000,
  })
}
