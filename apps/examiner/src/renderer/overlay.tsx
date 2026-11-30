import {
  StrictMode,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createRoot } from 'react-dom/client'

import '@extraschool/ui/styles.css'
import './overlay.css'

import type { OverlayCard } from '../shared/overlay'
import { spellOut } from '../shared/overlay'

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
 * Drag handlers for the card's bar.
 *
 * Pointer events, not `-webkit-app-region: drag`: the window is
 * `focusable: false`, and on Windows that stops Chromium's drag region
 * working at all -- see main/overlay.ts. Pointer capture so a fast drag
 * that leaves the bar keeps moving the card instead of stopping dead.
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

function Card() {
  const [card, setCard] = useState<OverlayCard | null>(null)
  const drag = useDragBar()

  useEffect(() => window.examiner.onOverlayCard(setCard), [])

  // H hides the card from here too, not only from the stage. An examiner
  // reaching for it is as likely to be looking at the card as at the stage,
  // and a shortcut that works in one window and not the other reads as the
  // shortcut being broken.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'h' || event.key === 'H') {
        event.preventDefault()
        void window.examiner.toggleOverlay(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!card) {
    return (
      // The bar is here too, and not only in the card below, because it is
      // the only drag region: a frameless window with no region cannot be
      // moved at all. Without it the card sat wherever it opened -- which
      // is exactly when an examiner wants to move it, before the session
      // starts and it is covering something.
      <div className="card card--waiting">
        <header className="card__bar" {...drag}>
          <span className="card__tag">Only you can see this</span>
          <span className="card__counts">Drag to move</span>
        </header>
        <div className="card__waiting-body">
          <p className="card__hint">Waiting for the session…</p>
        </div>
      </div>
    )
  }

  const word = card.current

  return (
    <div className="card">
      {/* The drag handle. The window is frameless, so without a region the
          examiner has no way to move it off something they need to see. */}
      <header className="card__bar" {...drag}>
        <span className="card__tag">Only you can see this</span>
        <span className="card__counts">
          Level {card.level} · word {card.seq} · {card.remaining} left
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
        <span className="card__kbd">H to hide</span>
      </footer>
    </div>
  )
}

const root = document.getElementById('overlay-root')
if (!root) throw new Error('#overlay-root is missing from overlay.html')

createRoot(root).render(
  <StrictMode>
    <Card />
  </StrictMode>,
)
