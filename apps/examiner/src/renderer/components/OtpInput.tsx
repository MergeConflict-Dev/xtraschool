import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'

/**
 * Six boxes for the code from the email (DESIGN.md 4.1).
 *
 * It owns the six slots rather than taking a string, because a string loses
 * which box is empty: ['1', '', '3', '4', '5', '6'] joined is "13456", and
 * split back it becomes 1-3-4-5-6 with everything shifted one place left. The
 * parent gets the joined value for its own use and clears the boxes by
 * remounting with a new key, which also returns the caret to the first box
 * without an effect that reaches in from outside.
 *
 * Six inputs is a worse shape for a screen reader than one, so each is
 * labelled with its position and the group carries the real label. The design
 * calls for six boxes; this is the cost of that and it is payable.
 */

const LENGTH = 6
const EMPTY: readonly string[] = Array.from({ length: LENGTH }, () => '')

export interface OtpInputProps {
  label: string
  onChange: (code: string) => void
  /** Fires once all six are filled, including by paste. */
  onComplete: (code: string) => void
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
}

export function OtpInput({
  label,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  describedBy,
}: OtpInputProps) {
  const groupId = useId()
  const [slots, setSlots] = useState<readonly string[]>(EMPTY)
  const boxes = useRef<(HTMLInputElement | null)[]>([])

  const focus = (index: number) => {
    const box = boxes.current[Math.min(Math.max(index, 0), LENGTH - 1)]
    box?.focus()
    box?.select()
  }

  const commit = (next: readonly string[]) => {
    setSlots(next)
    const code = next.join('')
    onChange(code)
    if (code.length === LENGTH) onComplete(code)
  }

  const handleInput = (index: number, raw: string) => {
    // The box already holds a character, so a keystroke arrives as two. The
    // last one is the one just typed.
    const digit = raw.replace(/\D/g, '').slice(-1)
    const next = [...slots]
    next[index] = digit
    commit(next)
    if (digit) focus(index + 1)
  }

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !slots[index]) {
      // Nothing here to delete, so delete the one behind and go there. The
      // alternative -- doing nothing -- leaves the caret stuck in an empty
      // box and reads as a broken field.
      event.preventDefault()
      const next = [...slots]
      next[index - 1] = ''
      commit(next)
      focus(index - 1)
      return
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      focus(index - 1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      focus(index + 1)
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    // Codes get pasted out of an email, where they arrive with spaces around
    // them and sometimes as "123 456".
    const digits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, LENGTH)
    if (!digits) return

    event.preventDefault()
    const next = Array.from({ length: LENGTH }, (_, i) => digits[i] ?? '')
    commit(next)
    focus(digits.length)
  }

  return (
    <div className="otp" role="group" aria-labelledby={groupId} aria-describedby={describedBy}>
      <span className="otp__label" id={groupId}>
        {label}
      </span>
      <div className="otp__boxes">
        {slots.map((digit, index) => (
          <input
            // The index is the identity: these six boxes never reorder.
            key={index}
            ref={(el) => {
              boxes.current[index] = el
            }}
            className="otp__box"
            value={digit}
            onChange={(event) => {
              handleInput(index, event.target.value)
            }}
            onKeyDown={(event) => {
              handleKeyDown(index, event)
            }}
            onPaste={handlePaste}
            onFocus={(event) => {
              event.target.select()
            }}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            aria-label={`Digit ${index + 1} of ${LENGTH}`}
            inputMode="numeric"
            // Only on the first box. Windows has no SMS to read a code out
            // of, but it costs nothing and is correct where it does work.
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            // Two, not one. At one the browser swallows a keystroke aimed
            // at a box that is already filled, so overtyping a digit does
            // nothing at all; at two the keystroke arrives and the last
            // character wins.
            maxLength={2}
            autoFocus={index === 0}
          />
        ))}
      </div>
    </div>
  )
}
