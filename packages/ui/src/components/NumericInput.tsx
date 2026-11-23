import { useCallback, type InputHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../internal/cx'
import { FieldShell } from './Field'

type Base = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'onBlur' | 'type' | 'size' | 'min' | 'max'
>

export interface NumericInputProps extends Base {
  label: ReactNode
  /** The raw text. Kept as a string so a half-typed "1." survives. */
  value: string
  onValueChange: (next: string) => void
  /** Fired on blur with the clamped, rounded value, or null if empty. */
  onCommit?: (value: number | null) => void
  min?: number
  max?: number
  /**
   * Decimal places allowed. 0 means integers only.
   *
   * DESIGN.md 2.4 says "Marks allow one decimal point (3 dp)", which reads
   * two ways -- one decimal place, or three. It is a prop rather than a
   * constant so the mark screens can state what they mean when PT-029
   * builds them, instead of this file guessing.
   */
  decimals?: number
  hint?: ReactNode
  error?: ReactNode
  compact?: boolean
  /** Kept for a screen reader, hidden on screen -- for a column of marks. */
  labelHidden?: boolean
  fieldClassName?: string
}

/** Everything that is not a digit, or a single leading-ish decimal point. */
function sanitise(raw: string, decimals: number): string {
  const cleaned = decimals > 0 ? raw.replace(/[^\d.]/g, '') : raw.replace(/\D/g, '')
  if (decimals === 0) return cleaned

  // Keep only the first decimal point: "1.2.3" becomes "1.23", which is
  // what someone fumbling the keypad meant.
  const firstDot = cleaned.indexOf('.')
  if (firstDot === -1) return cleaned
  const head = cleaned.slice(0, firstDot + 1)
  const tail = cleaned.slice(firstDot + 1).replace(/\./g, '')
  return head + tail.slice(0, decimals)
}

function clamp(value: number, min: number | undefined, max: number | undefined): number {
  if (min !== undefined && value < min) return min
  if (max !== undefined && value > max) return max
  return value
}

/**
 * DESIGN.md 2.4: "Numeric fields are text boxes with inputmode=numeric|
 * decimal, digits only, no spinners, clamped on blur."
 *
 * type="text" rather than type="number", and the reasons are worth keeping
 * written down because type="number" looks like the obvious choice:
 *
 *  - Its spinner arrows are a 12 px target nobody wants next to a mark.
 *  - A scroll wheel over a focused number input changes the value. Someone
 *    scrolling a long marks table silently edits whatever is under the
 *    pointer, and nothing on screen says so.
 *  - `.value` reads back as "" whenever the text is not a valid number, so
 *    "12abc" and an empty box are indistinguishable to the code.
 *  - Locale decimal separators (a comma, in much of the world) are accepted
 *    by the browser and then lost.
 *
 * Clamping happens on blur, not on every keystroke: clamping as you type
 * makes it impossible to replace "100" with "9" in a field capped at 50,
 * because the moment you delete the 1 you are at "00" and the field fights
 * back.
 */
export function NumericInput({
  label,
  value,
  onValueChange,
  onCommit,
  min,
  max,
  decimals = 0,
  hint,
  error,
  compact = false,
  labelHidden = false,
  className,
  fieldClassName,
  required,
  ...rest
}: NumericInputProps) {
  const handleChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      onValueChange(sanitise(event.target.value, decimals))
    },
    [onValueChange, decimals],
  )

  const handleBlur = useCallback(() => {
    if (value.trim() === '') {
      onCommit?.(null)
      return
    }

    const parsed = Number(value)
    if (Number.isNaN(parsed)) {
      // Only reachable from a lone "." -- sanitise has already removed
      // everything else that could get here.
      onValueChange('')
      onCommit?.(null)
      return
    }

    const clamped = clamp(parsed, min, max)
    const rounded = decimals > 0 ? Number(clamped.toFixed(decimals)) : Math.round(clamped)
    onValueChange(String(rounded))
    onCommit?.(rounded)
  }, [value, min, max, decimals, onValueChange, onCommit])

  return (
    <FieldShell
      label={label}
      labelHidden={labelHidden}
      {...(hint !== undefined ? { hint } : {})}
      {...(error !== undefined ? { error } : {})}
      required={required === true}
      {...(fieldClassName !== undefined ? { className: fieldClassName } : {})}
    >
      {({ id, describedBy }) => (
        <input
          id={id}
          type="text"
          // numeric brings a keypad with no decimal key, decimal brings one
          // with. Getting this wrong on a tablet means the examiner cannot
          // type the mark they are looking at.
          inputMode={decimals > 0 ? 'decimal' : 'numeric'}
          // Tells a browser's autofill and a password manager to stay out
          // of a marks column.
          autoComplete="off"
          className={cx('es-input', 'es-input--numeric', compact && 'es-input--sm', className)}
          value={value}
          onChange={handleChange}
          onBlur={handleBlur}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          required={required}
          {...rest}
        />
      )}
    </FieldShell>
  )
}
