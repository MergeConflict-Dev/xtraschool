import { useEffect, useState } from 'react'

/**
 * Keep an element mounted while it animates out.
 *
 * React unmounts the moment a condition flips, which is why so many dialogs
 * animate in and then vanish on close -- there is nothing left to animate.
 * This holds the node for `exitMs` after `open` goes false, and reports the
 * data-state the stylesheet keys off.
 *
 * A timer rather than a `transitionend` listener on purpose: transitionend
 * never fires if the element is display:none, if the transition is
 * interrupted, or if the user has reduced motion on and the duration is
 * effectively zero. Each of those leaves a dialog stuck on screen forever.
 * A timer is the version that cannot wedge.
 */
export function usePresence(
  open: boolean,
  exitMs: number,
): { present: boolean; state: 'open' | 'closed' } {
  const [present, setPresent] = useState(open)
  // Whether the open state has been painted at least once. Separate from
  // `present` so the element can mount closed for one frame -- applying the
  // open state in the same paint as the mount leaves the browser nothing to
  // transition from, and the dialog appears instead of arriving.
  const [entered, setEntered] = useState(open)
  const [lastOpen, setLastOpen] = useState(open)

  // Adjusting state during render rather than in an effect. This is React's
  // own recommendation for "a prop changed and some state has to follow":
  // it re-renders before the browser paints, so nothing flashes, and it
  // avoids the cascading render that a setState inside an effect causes.
  if (open !== lastOpen) {
    setLastOpen(open)
    if (open) {
      setPresent(true)
      setEntered(false)
    }
  }

  useEffect(() => {
    if (!open || entered) return

    // Two frames, not one. A single frame can still land in the same paint
    // as the mount, and the transition is then skipped entirely --
    // intermittently, which is the worst kind of bug to chase.
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        setEntered(true)
      })
    })

    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [open, entered])

  useEffect(() => {
    if (open || !present) return

    const timer = setTimeout(() => {
      setPresent(false)
    }, exitMs)
    return () => {
      clearTimeout(timer)
    }
  }, [open, present, exitMs])

  return { present, state: open && entered ? 'open' : 'closed' }
}
