import { useId, type ReactNode } from 'react'
import { cx } from '../internal/cx'
import { Dismissable } from '../internal/Dismissable'
import { usePresence } from '../internal/usePresence'

/** Matches --dur-overlay-exit in tokens.css. */
const EXIT_MS = 180

export interface SlideOverProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  /** DESIGN.md 2.4: 560 px for New evaluation, 1040 px for sheet detail. */
  width?: 'default' | 'wide'
  footer?: ReactNode
  children: ReactNode
  className?: string
}

/**
 * DESIGN.md 2.3 Tier 3 and 2.4.
 *
 * A slide-over sits beside the page rather than on top of it: a 35 %
 * backdrop and, deliberately, no blur. The page behind stays readable
 * because you are often copying something out of it into the form. The
 * modal is the one that blurs, and that difference is how the two
 * announce what they are.
 */
export function SlideOver({
  open,
  onClose,
  title,
  description,
  width = 'default',
  footer,
  children,
  className,
}: SlideOverProps) {
  const titleId = useId()
  const descriptionId = useId()
  const { present, state } = usePresence(open, EXIT_MS)

  if (!present) return null

  return (
    <Dismissable
      open={open}
      onClose={onClose}
      className="es-overlay es-overlay--slide"
      state={state}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        {...(description !== undefined ? { 'aria-describedby': descriptionId } : {})}
        tabIndex={-1}
        className={cx('es-slideover', width === 'wide' && 'es-slideover--wide', className)}
      >
        <header className="es-slideover__header">
          <div>
            <h2 className="es-slideover__title" id={titleId}>
              {title}
            </h2>
            {description !== undefined ? (
              <p className="es-slideover__description" id={descriptionId}>
                {description}
              </p>
            ) : null}
          </div>
          {/* An icon button needs a name. "×" is announced as "times" or
           * not at all, which is no name. */}
          <button type="button" className="es-overlay__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="es-slideover__body">{children}</div>

        {footer !== undefined ? <footer className="es-slideover__footer">{footer}</footer> : null}
      </div>
    </Dismissable>
  )
}
