import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../internal/cx'

export type PillTone =
  'neutral' | 'success' | 'warning' | 'danger' | 'accent' | 'brand' | 'gold' | 'silver' | 'bronze'

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: PillTone
  /** A filled circle before the label, for status at a glance. */
  dot?: boolean
  children: ReactNode
}

const TONES: Record<PillTone, string> = {
  neutral: '',
  success: 'es-pill--success',
  warning: 'es-pill--warning',
  danger: 'es-pill--danger',
  accent: 'es-pill--accent',
  brand: 'es-pill--brand',
  gold: 'es-pill--gold',
  silver: 'es-pill--silver',
  bronze: 'es-pill--bronze',
}

/**
 * DESIGN.md 2.4, and principle 4: colour means something.
 *
 * green = done or confirmed, amber = needs a person, red = a discrepancy,
 * indigo = the AI's own mark, brand orange = top priority. A pill whose
 * tone is chosen because it looks nice breaks the only colour language the
 * product has.
 *
 * Tone is never the sole carrier of meaning -- the label says it too, which
 * is what makes the pills work in greyscale and for colour-blind users.
 */
export function Pill({ tone = 'neutral', dot = false, className, children, ...rest }: PillProps) {
  return (
    <span className={cx('es-pill', TONES[tone], className)} {...rest}>
      {dot ? <span className="es-pill__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
