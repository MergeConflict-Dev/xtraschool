import { useCallback, useEffect, useState } from 'react'

import type { DisplaySummary, OverlayState } from '../../shared/overlay'

const UNKNOWN: OverlayState = { open: false, protected: false, displayId: null }

/**
 * The examiner's card, from the stage's side (EX-010).
 *
 * The card is a separate window owned by the main process, so the stage does
 * not render it -- it asks after it and offers the one control that belongs
 * with the person rather than with the window: move it to the screen that is
 * not being shared.
 *
 * **It cannot be hidden, and there is nothing to hide it from.** There used
 * to be a Hide card button and an H shortcut, and they existed to answer a
 * fear the app had already answered: the card is excluded from screen
 * capture, so the room never sees it however long it sits there. What
 * hiding actually did was take the word away from the one person who needs
 * it, mid-session, with a single keystroke that was easy to hit by
 * accident. Moving it is the real need, and that is the control that
 * stayed.
 */
export function useOverlay(): {
  state: OverlayState
  displays: DisplaySummary[]
  moveTo: (displayId: number) => void
} {
  const [state, setState] = useState<OverlayState>(UNKNOWN)
  const [displays, setDisplays] = useState<DisplaySummary[]>([])

  useEffect(() => {
    void window.examiner.getOverlayState().then(setState)
    void window.examiner.listDisplays().then(setDisplays)
    // Pushed from main whenever the card moves, so the stage does not go
    // on naming a screen the card has left.
    return window.examiner.onOverlayChanged(setState)
  }, [])

  const moveTo = useCallback((displayId: number) => {
    void window.examiner.moveOverlay(displayId).then(setState)
    void window.examiner.listDisplays().then(setDisplays)
  }, [])

  return { state, displays, moveTo }
}
