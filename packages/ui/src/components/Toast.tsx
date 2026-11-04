import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cx } from '../internal/cx'

export type ToastTone = 'neutral' | 'success' | 'warning' | 'error'

export interface ToastOptions {
  tone?: ToastTone
  /** Milliseconds on screen. Infinity keeps it until dismissed. */
  duration?: number
  action?: { label: string; onClick: () => void }
}

export interface ToastRecord {
  id: string
  message: string
  tone: ToastTone
  duration: number
  action?: { label: string; onClick: () => void }
}

/** DESIGN.md 2.4: "one line, bottom centre, 2 s". */
const DEFAULT_DURATION = 2000

/**
 * Errors get longer, and this is a deliberate departure from the 2 s in
 * DESIGN.md. An error toast is required to say what went wrong *and what to
 * do about it*; two seconds is not long enough to read a sentence of
 * instruction, let alone act on it. Two seconds is right for "Saved".
 */
const ERROR_DURATION = 6000

/** At most three at once; older ones are dropped from the bottom. */
const MAX_VISIBLE = 3

type Listener = () => void

/**
 * A module-level store rather than a React context.
 *
 * It means `toast('Saved')` works from anywhere -- a service, an event
 * handler, a catch block -- with no provider to add and no hook to call
 * first. Mount `<Toaster />` once and the rest of the app never thinks
 * about it again. That is the single biggest reason people adopt a toast
 * library and keep using it.
 */
let toasts: ToastRecord[] = []
const listeners = new Set<Listener>()
let counter = 0

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): ToastRecord[] {
  return toasts
}

/** The server never has toasts, and the snapshot must be referentially stable. */
const EMPTY: ToastRecord[] = []
function getServerSnapshot(): ToastRecord[] {
  return EMPTY
}

export function dismissToast(id: string): void {
  toasts = toasts.filter((item) => item.id !== id)
  emit()
}

export function dismissAllToasts(): void {
  toasts = []
  emit()
}

function push(message: string, options: ToastOptions = {}): string {
  counter += 1
  const id = `toast-${String(counter)}`
  const tone = options.tone ?? 'neutral'
  const record: ToastRecord = {
    id,
    message,
    tone,
    duration: options.duration ?? (tone === 'error' ? ERROR_DURATION : DEFAULT_DURATION),
    ...(options.action ? { action: options.action } : {}),
  }
  toasts = [...toasts, record].slice(-MAX_VISIBLE)
  emit()
  return id
}

/**
 * Show a toast.
 *
 *   toast.success('Saved')
 *   toast.error('That file is not an Excel workbook. Export it as .xlsx and try again.')
 */
export const toast = Object.assign(
  (message: string, options?: ToastOptions) => push(message, options),
  {
    success: (message: string, options?: ToastOptions) =>
      push(message, { ...options, tone: 'success' }),
    warning: (message: string, options?: ToastOptions) =>
      push(message, { ...options, tone: 'warning' }),
    error: (message: string, options?: ToastOptions) =>
      push(message, { ...options, tone: 'error' }),
    dismiss: dismissToast,
    dismissAll: dismissAllToasts,
  },
)

function ToastItem({ record }: { record: ToastRecord }) {
  const [state, setState] = useState<'open' | 'closed'>('closed')
  const remaining = useRef(record.duration)
  const startedAt = useRef(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setState('open')
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [])

  const close = useCallback(() => {
    setState('closed')
    // Let the exit transition finish before the record leaves the store.
    setTimeout(() => {
      dismissToast(record.id)
    }, 160)
  }, [record.id])

  // The timer, paused while hovered or while the tab is in the background.
  //
  // The background case is the one people miss: a toast queued just before
  // someone switches tabs has expired by the time they look back, so the
  // only confirmation that their work saved was shown to an empty screen.
  useEffect(() => {
    if (!Number.isFinite(record.duration)) return
    if (paused) return

    startedAt.current = Date.now()
    const timer = setTimeout(close, remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current -= Date.now() - startedAt.current
    }
  }, [paused, record.duration, close])

  useEffect(() => {
    const onVisibility = () => {
      setPaused(document.hidden)
    }
    document.addEventListener('visibilitychange', onVisibility)
    onVisibility()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return (
    <div
      className={cx('es-toast', `es-toast--${record.tone}`)}
      data-state={state}
      onMouseEnter={() => {
        setPaused(true)
      }}
      onMouseLeave={() => {
        setPaused(false)
      }}
    >
      <span className="es-toast__dot" aria-hidden="true" />
      <span className="es-toast__message">{record.message}</span>
      {record.action ? (
        <button
          type="button"
          className="es-toast__action"
          onClick={() => {
            record.action?.onClick()
            close()
          }}
        >
          {record.action.label}
        </button>
      ) : null}
      <button type="button" className="es-toast__dismiss" onClick={close} aria-label="Dismiss">
        ×
      </button>
    </div>
  )
}

/**
 * Mount once, near the root. DESIGN.md 2.5 asks for a live region, which is
 * what makes a toast reach someone who cannot see the bottom of the screen.
 *
 * Two regions, not one: `assertive` interrupts whatever the screen reader
 * is saying, which is right for an error and rude for "Saved". Splitting
 * them is the only way to get both.
 */
export function Toaster() {
  const records = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  const polite = records.filter((record) => record.tone !== 'error')
  const assertive = records.filter((record) => record.tone === 'error')

  return (
    <>
      <div className="es-toaster" role="region" aria-label="Notifications">
        {records.map((record) => (
          <ToastItem key={record.id} record={record} />
        ))}
      </div>

      {/* The visible stack is not itself a live region: announcing that
       * node would announce the dismiss button alongside every message,
       * and aria-hidden is not available either because the buttons in it
       * are focusable. So the words are mirrored here instead.
       *
       * That means each message is in the DOM twice. Query the
       * "Notifications" region when you want the visible one. */}
      <div className="es-sr-only" role="status" aria-live="polite">
        {polite.map((record) => (
          <p key={record.id}>{record.message}</p>
        ))}
      </div>
      <div className="es-sr-only" role="alert" aria-live="assertive">
        {assertive.map((record) => (
          <p key={record.id}>{record.message}</p>
        ))}
      </div>
    </>
  )
}
