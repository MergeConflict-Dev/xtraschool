import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from '../internal/cx'

export type ButtonVariant = 'primary' | 'secondary' | 'soft' | 'danger' | 'ghost'
export type ButtonSize = 'sm' | 'md' | 'lg' | 'stage'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  /** `lg` is the forms size (40 px); `stage` is the examiner's (52 px). */
  size?: ButtonSize
  /** Shows a spinner and blocks further presses. Keeps the label. */
  loading?: boolean
  block?: boolean
  icon?: ReactNode
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'es-btn--primary',
  secondary: '',
  soft: 'es-btn--soft',
  danger: 'es-btn--danger',
  ghost: 'es-btn--ghost',
}

const SIZES: Record<ButtonSize, string> = {
  sm: 'es-btn--sm',
  md: '',
  lg: 'es-btn--lg',
  stage: 'es-btn--stage',
}

/**
 * DESIGN.md 2.4.
 *
 * `type` defaults to "button". HTML defaults it to "submit", which means a
 * Cancel button dropped into a form submits it -- a bug that only shows up
 * once there is a form, and then looks like the form is broken.
 *
 * The label stays visible while loading and the spinner is added beside it,
 * rather than replacing the text. Swapping label for spinner changes the
 * button's width mid-click and shifts everything next to it.
 *
 * Labels should name the outcome and the count: "Evaluate 11 pending",
 * "Accept all AI marks · 7".
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  block = false,
  icon,
  disabled,
  className,
  children,
  type,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type ?? 'button'}
      className={cx('es-btn', VARIANTS[variant], SIZES[size], block && 'es-btn--block', className)}
      disabled={disabled === true || loading}
      data-loading={loading ? 'true' : undefined}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <span className="es-btn__spinner" aria-hidden="true" />
      ) : icon ? (
        <span className="es-btn__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children}
    </button>
  )
}
