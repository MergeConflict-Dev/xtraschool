import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * Everything a slide-over and a modal need in common: a portal, Escape to
 * close, a click on the backdrop to close, a focus trap, and focus handed
 * back to whatever opened it.
 *
 * The last of those is the one people skip. Without it, closing a dialog
 * drops focus onto <body> and the next Tab starts again from the top of the
 * page -- which for a keyboard user means losing their place entirely, every
 * time they cancel.
 *
 * The caller renders the panel and puts role="dialog" on it. This component
 * finds it rather than wrapping it: a wrapper would need display:contents to
 * stay out of the layout, and display:contents on an element carrying a role
 * has a history of dropping that role out of the accessibility tree.
 */
export function Dismissable({
  open,
  onClose,
  closeOnBackdrop = true,
  initialFocus = 'panel',
  className,
  state,
  children,
}: {
  open: boolean
  onClose: () => void
  closeOnBackdrop?: boolean
  /**
   * Where focus lands when the dialog opens.
   *
   * 'panel' -- the dialog itself, so the screen reader reads the title and
   * Tab walks the content in order. The right default for anything with a
   * form in it: the first focusable element is the close button, and
   * opening "New evaluation" only to land on Close is a small insult.
   *
   * 'first' -- the first focusable element, for a dialog whose first
   * control is deliberately the safe one. ConfirmModal uses it so Cancel
   * is where a hurried Enter goes.
   */
  initialFocus?: 'panel' | 'first'
  className: string
  state: 'open' | 'closed'
  children: ReactNode
}) {
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const restoreTo = useRef<HTMLElement | null>(null)

  // Captured when the dialog opens, used when it unmounts. Read at open
  // time because by the time this closes the element may be long gone.
  useEffect(() => {
    if (!open) return
    restoreTo.current = document.activeElement as HTMLElement | null
    return () => {
      const target = restoreTo.current
      if (target && document.contains(target)) {
        target.focus()
        return
      }
      // The control that opened this is gone -- a confirm whose action
      // removed its own button. Focus the dialog still open underneath, if
      // any, or Escape and Tab would fall through to the page behind it.
      // Not this one: it stays in the DOM for its exit animation.
      const own = backdropRef.current
      const underneath = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'),
      )
        .filter((dialog) => !own?.contains(dialog))
        .at(-1)
      underneath?.focus()
    }
  }, [open])

  // Move focus inside. Callers put tabIndex={-1} on the panel so it can
  // take focus itself: a dialog that leaves focus on the page behind it is
  // one the screen reader keeps reading straight past.
  useEffect(() => {
    if (!open) return
    const backdrop = backdropRef.current
    if (!backdrop) return
    const panel = backdrop.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]')
    const target =
      initialFocus === 'first' ? (backdrop.querySelector<HTMLElement>(FOCUSABLE) ?? panel) : panel
    target?.focus()
  }, [open, initialFocus])

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
        return
      }

      if (event.key !== 'Tab') return

      const backdrop = backdropRef.current
      if (!backdrop) return
      const focusable = Array.from(backdrop.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return

      // Wrap at both ends. Without this, Tab walks out of the dialog and
      // into the page behind it, where the user can operate the controls
      // the dialog exists to block.
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    },
    [onClose],
  )

  // Lock the page behind the dialog. Restoring the previous value rather
  // than clearing it matters when two overlays stack: the inner one must
  // not unlock the page the outer one is still covering.
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  return createPortal(
    <div
      ref={backdropRef}
      className={className}
      data-state={state}
      onMouseDown={(event) => {
        // mousedown, not click: a click fires when the press started inside
        // the panel and the release landed outside, so selecting text and
        // dragging past the edge would close the dialog and lose the form.
        if (closeOnBackdrop && event.target === event.currentTarget) onClose()
      }}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    document.body,
  )
}
