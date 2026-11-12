import { useCallback, useEffect, useState } from 'react'

import type { DisplaySummary, OverlayState } from '../../shared/overlay'

const UNKNOWN: OverlayState = { open: false, visible: false, protected: false, displayId: null }

/**
 * The examiner's card, from the stage's side (EX-010).
 *
 * The card is a separate window owned by the main process, so the stage does
 * not render it — it asks after it and offers the two controls that belong
 * with the person rather than with the window: hide it, and move it to the
 * screen that is not being shared.
 */
export function useOverlay(): {
  state: OverlayState
  displays: DisplaySummary[]
  toggle: (visible?: boolean) => void
  moveTo: (displayId: number) => void
} {
  const [state, setState] = useState<OverlayState>(UNKNOWN)
  const [displays, setDisplays] = useState<DisplaySummary[]>([])

  useEffect(() => {
    void window.examiner.getOverlayState().then(setState)
    void window.examiner.listDisplays().then(setDisplays)
    // Pushed from main whenever the card moves or is hidden, including when
    // the overlay window's own H press does it — otherwise the stage would
    // go on claiming the card is visible.
    return window.examiner.onOverlayChanged(setState)
  }, [])

  const toggle = useCallback((visible?: boolean) => {
    void window.examiner.toggleOverlay(visible).then(setState)
  }, [])

  const moveTo = useCallback((displayId: number) => {
    void window.examiner.moveOverlay(displayId).then(setState)
    void window.examiner.listDisplays().then(setDisplays)
  }, [])

  // H, from the stage. Not a global shortcut: `globalShortcut` would take the
  // letter H away from every other application on the machine, so typing a
  // message in Teams mid-session would hide the card instead of writing an
  // h. Both windows listen for it locally instead.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'h' && event.key !== 'H') return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, select')) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle])

  return { state, displays, toggle, moveTo }
}
