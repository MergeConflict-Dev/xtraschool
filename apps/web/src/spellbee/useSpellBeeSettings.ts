import type { Scope } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'

/**
 * Which contests the examiner app may run (PT-0xx).
 *
 * One row behind the whole platform: turning State off here takes the
 * State button off every examiner's setup screen, everywhere, at their
 * next session. Small panel, wide blast radius -- which is why only an
 * Admin may save it and why the change is written to the audit log.
 */

/** Both, in the order they are always shown. Mirrors shared/settings.ts. */
export const SCOPES = ['state', 'national'] as const satisfies readonly Scope[]

export const SCOPE_LABELS: Record<Scope, string> = {
  state: 'State',
  national: 'National',
}

/** One line each, so the choice is not two words and a guess. */
export const SCOPE_HINTS: Record<Scope, string> = {
  state: 'Round 1 plays the recording. Examiners may sit students for the state contest.',
  national: 'Round 1 is read from the pronunciation. Examiners may sit students nationally.',
}

export const SPELLBEE_SETTINGS_KEY = ['settings', 'spellbee'] as const

/**
 * Asked only while the panel is open.
 *
 * Nothing on the Spell Bee screen changes with this setting -- the word
 * list is the same list either way -- so loading it with the page would be
 * a request on every visit to answer a question nobody asked.
 */
export function useSpellBeeScopes({ enabled = true } = {}) {
  return useQuery({
    queryKey: SPELLBEE_SETTINGS_KEY,
    queryFn: () => api.settings.getSpellbeeSettings(),
    enabled,
  })
}

export function useSaveSpellBeeScopes() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (scopes: readonly Scope[]) =>
      api.settings.putSpellbeeSettings({ requestBody: { scopes: [...scopes] } }),
    // The answer is the new value, so the cache is written from it rather
    // than invalidated: a refetch would blank the checkboxes for a moment
    // on the way to the same two booleans.
    onSuccess: (saved) => client.setQueryData(SPELLBEE_SETTINGS_KEY, saved),
  })
}
