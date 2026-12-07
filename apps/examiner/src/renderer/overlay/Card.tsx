import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import type { OverlayCard, OverlayCorner } from '../../shared/overlay'
import { spellOut } from '../../shared/overlay'

/**
 * The examiner's card (EX-010).
 *
 * A second renderer, in its own window, because that window is excluded from
 * screen capture and a div inside the stage cannot be. Everything it knows
 * arrives over one push channel; it invokes nothing and cannot change the
 * session. That is deliberate — this window has no frame, never takes focus,
 * and sits above a live screen share, so the fewer things a stray click can
 * do here the better.
 */
/**
 * Drag handlers for the card.
 *
 * Spread over the whole card, not just its bar. The bar is nine pixels of
 * padding and a line of text, and an examiner reaching for it mid-session
 * with a child waiting misses it more often than they hit it. Nothing
 * inside the card is clickable, so every pixel of it can move the window.
 *
 * Pointer events, not `-webkit-app-region: drag`: the window is
 * `focusable: false`, and on Windows that stops Chromium's drag region
 * working at all -- see main/overlay.ts. Pointer capture so a fast drag
 * that leaves the card keeps moving it instead of stopping dead.
 */
function useDragBar() {
  const start = useRef<{ x: number; y: number } | null>(null)

  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      start.current = { x: event.screenX, y: event.screenY }
      event.currentTarget.setPointerCapture(event.pointerId)
      window.examiner.beginOverlayDrag()
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (!start.current) return
      window.examiner.dragOverlay(event.screenX - start.current.x, event.screenY - start.current.y)
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      if (!start.current) return
      start.current = null
      event.currentTarget.releasePointerCapture(event.pointerId)
      window.examiner.endOverlayDrag()
    },
  }
}

/**
 * The four corner grips.
 *
 * Measured from where the pointer went down, like the drag, and pointer
 * capture for the same reason: a gesture that leaves the grip keeps sizing
 * the window instead of stopping dead.
 *
 * `stopPropagation` is what keeps a grip from also moving the window. The
 * whole card is the drag handle, so without it a corner pull would start a
 * drag and a resize at once and the card would slide while it grew.
 */
const CORNERS: OverlayCorner[] = ['nw', 'ne', 'se', 'sw']

function Grips() {
  const start = useRef<{ x: number; y: number } | null>(null)

  return (
    <>
      {CORNERS.map((corner) => (
        <span
          key={corner}
          className={`card__grip card__grip--${corner}`}
          // Decorative to assistive technology: there is nothing here to
          // read, and the card can be sized from the stage's own controls.
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.stopPropagation()
            start.current = { x: event.screenX, y: event.screenY }
            event.currentTarget.setPointerCapture(event.pointerId)
            window.examiner.beginOverlayResize(corner)
          }}
          onPointerMove={(event) => {
            if (!start.current) return
            event.stopPropagation()
            window.examiner.resizeOverlay(
              event.screenX - start.current.x,
              event.screenY - start.current.y,
            )
          }}
          onPointerUp={(event) => {
            if (!start.current) return
            event.stopPropagation()
            start.current = null
            event.currentTarget.releasePointerCapture(event.pointerId)
            window.examiner.endOverlayResize()
          }}
        />
      ))}
    </>
  )
}

export function Card() {
  const [card, setCard] = useState<OverlayCard | null>(null)
  const drag = useDragBar()

  useEffect(() => window.examiner.onOverlayCard(setCard), [])

  if (!card) {
    return (
      // Draggable from anywhere, like the card below: this is exactly when
      // an examiner wants to move it, before the session starts and it is
      // covering something.
      <div className="card card--waiting" {...drag}>
        <header className="card__bar">
          <span className="card__tag">Only you can see this</span>
          <span className="card__counts">Drag to move</span>
        </header>
        <div className="card__waiting-body">
          <p className="card__hint">Waiting for the session…</p>
        </div>
        <Grips />
      </div>
    )
  }

  const word = card.current

  return (
    // The whole card is the drag handle. The window is frameless, so
    // without a region the examiner has no way to move it off something
    // they need to see -- and a 30px bar is a small target to find while a
    // child is waiting.
    <div className="card" {...drag}>
      <header className="card__bar">
        <span className="card__tag">Only you can see this</span>
        <span className="card__counts">
          Round {card.level} · word {card.seq} · {card.remaining} left
        </span>
      </header>

      {word ? (
        <div className="card__body">
          <p className="card__word">{word.word}</p>
          <p className="card__spelling">{spellOut(word.word)}</p>
          {word.meaning && <p className="card__meaning">{word.meaning}</p>}
          <p className="card__plays">
            {word.plays === 1 ? 'Played once' : `Played ${word.plays} times`}
          </p>
          {/* Here rather than on the stage, where it used to be: a room told
              the app is missing a recording learns nothing it can act on,
              and the examiner is the one who may have to explain afterwards
              why that word sounded different. */}
          {card.fellBack && (
            <p className="card__note">
              No Indian recording for this word on this computer — it was read in British.
            </p>
          )}
        </div>
      ) : (
        <div className="card__body">
          <p className="card__hint">
            No word on the stage. Press Next, or end the level if it is spent.
          </p>
        </div>
      )}

      <footer className="card__foot">
        <span>
          Asked: L1 {card.asked[1]} · L2 {card.asked[2]}
        </span>
        <span className="card__kbd">Drag to move</span>
      </footer>
      <Grips />
    </div>
  )
}
