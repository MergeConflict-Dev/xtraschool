import { toast } from '@extraschool/ui'
import { useCallback, useEffect, useState } from 'react'

import type { SyncOutcome, SyncProgress, SyncState } from '../../shared/sync'

/**
 * One sync for the whole app.
 *
 * Owned here rather than by the word list because the Sync button lives in
 * the top bar, where it is reachable from every screen -- an examiner who
 * notices "3 new words" while setting up a session should not have to go
 * back to the list to act on it.
 *
 * Single instance, single run. Two components each holding their own
 * `syncing` flag would let a second sync start while the first was still
 * writing, and the only symptom would be a word count that settles on the
 * wrong number.
 */
export interface UseSync {
  state: SyncState | null
  progress: SyncProgress | null
  syncing: boolean
  run: (options?: RunOptions) => Promise<SyncOutcome | undefined>
  refresh: () => void
}

export interface RunOptions {
  /**
   * Say nothing unless the word list actually changed.
   *
   * For the sync that runs by itself at startup. An examiner who presses
   * Sync is asking a question and deserves an answer either way; one who
   * merely opened the app did not ask, and "Already up to date." on every
   * launch is a notification that trains people to dismiss notifications.
   * Offline is silent for the same reason -- a laptop in a school hall is
   * offline most of the day, and the app is built to work that way.
   */
  quiet?: boolean
}

export function useSync(onSynced?: () => void): UseSync {
  const [state, setState] = useState<SyncState | null>(null)
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [syncing, setSyncing] = useState(false)

  const refresh = useCallback(() => {
    window.examiner.getSyncState().then(setState, () => undefined)
  }, [])

  useEffect(() => {
    refresh()
    return window.examiner.onSyncProgress(setProgress)
  }, [refresh])

  const run = useCallback(
    async (options?: RunOptions) => {
      if (syncing) return
      setSyncing(true)
      setProgress({ phase: 'words', words: 0, wordsTotal: 0, audio: 0, audioTotal: 0 })

      const outcome = await window.examiner.syncNow()

      setSyncing(false)
      setProgress(null)
      setState(await window.examiner.getSyncState())

      const changed =
        outcome.ok && outcome.words.added + outcome.words.updated + outcome.words.deleted > 0
      const message = describe(outcome)
      if (message && (!options?.quiet || changed)) {
        toast(message, { tone: outcome.ok ? 'success' : 'warning' })
      }

      onSynced?.()
      return outcome
    },
    [syncing, onSynced],
  )

  return { state, progress, syncing, run, refresh }
}

export function describe(outcome: SyncOutcome | null): string | null {
  if (outcome === null) return null
  if (outcome.ok) {
    const { added, updated, deleted } = outcome.words
    if (added + updated + deleted === 0) return 'Already up to date.'
    const parts = [
      added > 0 ? `${added} new` : null,
      updated > 0 ? `${updated} changed` : null,
      deleted > 0 ? `${deleted} withdrawn` : null,
    ].filter(Boolean)
    const audio = outcome.audio.downloaded > 0 ? `, ${outcome.audio.downloaded} recordings` : ''
    return `${parts.join(', ')}${audio}.`
  }
  // Each failure says what an examiner can do about it, and offline says
  // nothing alarming: a laptop in a school hall is offline most of the day.
  switch (outcome.reason) {
    case 'offline':
      return 'No connection. The words already on this computer still work.'
    case 'not_configured':
      return 'This copy has no portal address configured.'
    case 'signed_out':
      return 'Sign in again to sync.'
    case 'session_running':
      return 'Not while a session is running.'
    default:
      return outcome.detail ?? 'The portal could not be reached.'
  }
}
