import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { cx } from '../internal/cx'

export interface FieldShellProps {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  /** Keeps the label for screen readers and takes it off the screen. */
  labelHidden?: boolean
  className?: string
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode
}

/**
 * Label, hint and error around a control, wired together with ids.
 *
 * The wiring is the point. A hint that is not referenced by aria-describedby
 * is invisible to a screen reader, and an error message that is only red
 * text is invisible to anyone who cannot see red -- which is roughly one man
 * in twelve.
 */
export function FieldShell({
  label,
  hint,
  error,
  required = false,
  labelHidden = false,
  className,
  children,
}: FieldShellProps) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined

  return (
    <div className={cx('es-field', className)}>
      {/* Hidden from sight, never from the accessibility tree. A control
          whose purpose is obvious from its surroundings can lose its
          visible label; a control with no label at all is unusable to
          anyone not looking at it. */}
      <label className={cx('es-field__label', labelHidden && 'es-sr-only')} htmlFor={id}>
        {label}
        {required ? (
          <span className="es-field__required" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>

      {children({ id, describedBy })}

      {hint ? (
        <span className="es-field__hint" id={hintId}>
          {hint}
        </span>
      ) : null}
      {/* role="alert" so it is announced when it appears, not only when the
       * field is next focused. */}
      {error ? (
        <span className="es-field__error" id={errorId} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  )
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  fieldClassName?: string
  /** Keeps the label for screen readers and takes it off the screen. */
  labelHidden?: boolean
}

/** DESIGN.md 2.4: 36 px, grey at rest, white with an indigo halo on focus. */
export function Input({
  label,
  hint,
  error,
  required,
  labelHidden,
  className,
  fieldClassName,
  ...rest
}: InputProps) {
  return (
    <FieldShell
      label={label}
      labelHidden={labelHidden === true}
      {...(hint !== undefined ? { hint } : {})}
      {...(error !== undefined ? { error } : {})}
      required={required === true}
      {...(fieldClassName !== undefined ? { className: fieldClassName } : {})}
    >
      {({ id, describedBy }) => (
        <input
          id={id}
          className={cx('es-input', className)}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          required={required}
          {...rest}
        />
      )}
    </FieldShell>
  )
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  fieldClassName?: string
  /** Keeps the label for screen readers and takes it off the screen. */
  labelHidden?: boolean
}

/**
 * A real <select>, styled.
 *
 * Not a custom listbox: the native control brings keyboard behaviour,
 * type-ahead, screen-reader support and -- on a phone -- the platform's own
 * wheel picker. A hand-rolled replacement has to re-earn all of that, and
 * usually re-earns about half.
 */
export function Select({
  label,
  hint,
  error,
  required,
  labelHidden,
  className,
  fieldClassName,
  children,
  ...rest
}: SelectProps) {
  return (
    <FieldShell
      label={label}
      labelHidden={labelHidden === true}
      {...(hint !== undefined ? { hint } : {})}
      {...(error !== undefined ? { error } : {})}
      required={required === true}
      {...(fieldClassName !== undefined ? { className: fieldClassName } : {})}
    >
      {({ id, describedBy }) => (
        <select
          id={id}
          className={cx('es-select', className)}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          required={required}
          {...rest}
        >
          {children}
        </select>
      )}
    </FieldShell>
  )
}
