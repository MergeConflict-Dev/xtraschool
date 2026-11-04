import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../internal/cx'

// `title` is omitted from the div's own attributes first: there it means
// the tooltip, a string, and here it means the card's heading, which is a
// node. Leaving both in scope makes the heading unable to hold an element.
export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode
  subtitle?: ReactNode
  /** Rendered at the right of the header: filters, a count, an action. */
  actions?: ReactNode
  footer?: ReactNode
  /**
   * Drop the body padding. For a Table, whose own borders are the card's
   * and whose sticky header has to reach the edge.
   */
  flush?: boolean
  children?: ReactNode
}

/**
 * DESIGN.md 2.3, Tier 1 elevation: a 1 px border and no shadow.
 *
 * Shadows start at popovers. On a page of twelve cards, twelve shadows read
 * as noise; hairlines keep it dense but calm, which is principle 5.
 *
 * The title renders as an <h2> because cards are section headings on every
 * screen that uses them, and a page whose only headings are its <h1> is a
 * page a screen-reader user has to walk through line by line.
 */
export function Card({
  title,
  subtitle,
  actions,
  footer,
  flush = false,
  className,
  children,
  ...rest
}: CardProps) {
  const hasHeader = title !== undefined || actions !== undefined

  return (
    <div className={cx('es-card', flush && 'es-card--flush', className)} {...rest}>
      {hasHeader ? (
        <div className="es-card__header">
          <div>
            {title !== undefined ? <h2 className="es-card__title">{title}</h2> : null}
            {subtitle !== undefined ? <p className="es-card__subtitle">{subtitle}</p> : null}
          </div>
          {actions !== undefined ? <div>{actions}</div> : null}
        </div>
      ) : null}

      {children !== undefined ? <div className="es-card__body">{children}</div> : null}

      {footer !== undefined ? <div className="es-card__footer">{footer}</div> : null}
    </div>
  )
}
