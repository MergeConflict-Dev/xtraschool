import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The 60-second poll behind the Sync button's badge (EX-005).
 *
 * DESIGN.md 4.2: the button carries a blinking orange dot and "n new words
 * — sync" when the portal has changes. This hook is the "when".
 *
 * Three things decide its shape, and all three are about a machine that
 * runs all day in a school hall:
 *
 * **It stops while a session runs.** Main refuses the poll outright, but
 * stopping the timer too means the app is not waking up every minute to be
 * told no. A contest can run for hours.
 *
 * **A failed poll is silent.** Offline is the normal state of this laptop,
 * and a message about it every sixty seconds is how an examiner learns to
 * ignore messages. The badge simply keeps whatever it last knew.
 *
 * **It polls once on mount, then on the interval.** Waiting a full minute
 * to notice words that arrived while the app was closed is a minute of an
 * examiner looking at a list they have been told is out of date.
 */

/** DEVELOPMENT.md 3.7 and the acceptance both say 60 s. */
export const POLL_MS = 60_000

export interface NewWords {
  /** How many changes the portal says are waiting. 0 means up to date. */
  pending: number
  /** Ask now -- after a sync, or when a session ends. */
  refresh: () => void
}

export function useNewWords(options: { paused: boolean }): NewWords {
  const [pending, setPending] = useState(0)
  const { paused } = options

  // Held in a ref so the interval effect does not restart every time the
  // count changes -- a timer that resets on each tick never fires on time.
  const alive = useRef(true)

  const ask = useCallback(() => {
    window.examiner.checkForUpdates().then(
      (status) => {
        if (!alive.current) return
        // Null means it could not be asked: offline, or a session is
        // running. Keep the last known count rather than claiming zero,
        // which would make the badge disappear for the wrong reason.
        if (status !== null) setPending(status.pending)
      },
      () => {
        // Already quiet by design; nothing to add.
      },
    )
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (paused) return

    ask()
    const id = setInterval(ask, POLL_MS)
    return () => {
      clearInterval(id)
    }
  }, [paused, ask])

  const refresh = useCallback(() => {
    setPending(0)
    ask()
  }, [ask])

  return { pending, refresh }
}
