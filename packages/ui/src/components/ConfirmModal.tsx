import { useId, type ReactNode } from 'react'
import { Button } from './Button'
import { Dismissable } from '../internal/Dismissable'
import { usePresence } from '../internal/usePresence'

/** Matches --dur-overlay-exit in tokens.css. */
const EXIT_MS = 180

export interface ConfirmModalProps {
  open: boolean
  onCancel: () => void
  onConfirm: () => void
  title: ReactNode
  /**
   * What will happen, in plain words. DESIGN.md section 5 and principle 1:
   * "This removes 42 students and their uploaded sheets", not "Are you
   * sure?" -- which asks a question the person cannot answer without the
   * information this sentence is supposed to give them.
   */
  message: ReactNode
  /** Names the outcome: "Remove 42 students", not "OK". */
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  loading?: boolean
  /**
   * Holds the confirm button back until the person has done what the
   * message asks -- typed the contest's name, say, before it is deleted.
   */
  confirmDisabled?: boolean
}

/**
 * DESIGN.md 2.4: "used for every destructive or irreversible action; never
 * the browser confirm()."
 *
 * Not `confirm()` because it cannot be styled, cannot be tested, blocks the
 * event loop, says "localhost:5173 says" above the message, and on some
 * browsers offers to suppress itself permanently -- after which destructive
 * actions happen silently.
 *
 * Cancel is first in the DOM, so it is where focus lands and where Enter
 * goes. On a dialog that deletes something, the safe option should be the
 * one a hurried person hits.
 */
export function ConfirmModal({
  open,
  onCancel,
  onConfirm,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  loading = false,
  confirmDisabled = false,
}: ConfirmModalProps) {
  const titleId = useId()
  const messageId = useId()
  const { present, state } = usePresence(open, EXIT_MS)

  if (!present) return null

  return (
    <Dismissable
      open={open}
      onClose={onCancel}
      // Clicking away from a confirm is ambiguous -- it could be a misclick
      // on the backdrop of a dialog that deletes 42 rows -- so the only
      // ways out are Cancel and Escape, both of which are unmistakable.
      closeOnBackdrop={false}
      // Cancel is first in the DOM, so this puts focus there.
      initialFocus="first"
      className="es-overlay es-overlay--modal"
      state={state}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        tabIndex={-1}
        className="es-modal"
      >
        <div className="es-modal__body">
          <h2 className="es-modal__title" id={titleId}>
            {title}
          </h2>
          <p className="es-modal__message" id={messageId}>
            {message}
          </p>
        </div>

        <div className="es-modal__footer">
          <Button onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={loading}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dismissable>
  )
}
