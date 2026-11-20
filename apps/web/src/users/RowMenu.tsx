import { useEffect, useRef, useState, type CSSProperties } from 'react'

export interface RowMenuItem {
  label: string
  onSelect: () => void
  danger?: boolean
}

/**
 * The ⋮ at the end of a row, and the few things it offers.
 *
 * The menu is `position: fixed` at the button's corner rather than absolute
 * inside the row: the table scrolls inside its card, and an absolute menu on
 * the last row would be cut off by that card's edge.
 *
 * It closes on an outside click, Escape and any scroll, because a fixed menu
 * left open while the page scrolls floats away from the row it belongs to.
 */
export function RowMenu({ label, items }: { label: string; items: readonly RowMenuItem[] }) {
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!place) return
    menu.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const close = () => setPlace(null)
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
        button.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [place])

  function toggle() {
    if (place) {
      setPlace(null)
      return
    }
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    setPlace({ top: rect.bottom + 6, right: window.innerWidth - rect.right })
  }

  return (
    // The row opens the person's panel on click; nothing in here should.
    <div
      className="es-rowMenu"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        ref={button}
        type="button"
        className="es-rowMenu__button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={place !== null}
        onClick={toggle}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="3.5" r="1.4" fill="currentColor" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
          <circle cx="8" cy="12.5" r="1.4" fill="currentColor" />
        </svg>
      </button>

      {place && (
        <div ref={menu} className="es-rowMenu__menu" role="menu" style={place}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className="es-rowMenu__item"
              data-danger={item.danger || undefined}
              onClick={() => {
                setPlace(null)
                item.onSelect()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
