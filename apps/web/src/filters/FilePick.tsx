import { type ReactNode, type Ref, useState } from 'react'

const SIZE = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 })

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${SIZE.format(bytes / 1024)} KB`
  return `${SIZE.format(bytes / (1024 * 1024))} MB`
}

/**
 * One file, chosen or dropped: the browser's own file input is hidden
 * behind a button, and the picked file is named with its size, so the
 * panel says what it is reading rather than "No file chosen".
 *
 * The input keeps its accessible name, so a screen reader -- and a test --
 * finds it as before.
 */
export function FilePick({
  label,
  accept,
  file,
  onFile,
  disabled = false,
  title,
  hint,
  inputRef,
}: {
  /** The input's accessible name, e.g. "Student master file". */
  label: string
  accept: string
  file: File | null
  onFile: (file: File | null) => void
  disabled?: boolean
  /** What to choose, e.g. "Choose the student master". */
  title: string
  hint?: ReactNode
  inputRef?: Ref<HTMLInputElement>
}) {
  const [over, setOver] = useState(false)
  return (
    <div
      className="es-filePick"
      data-over={over || undefined}
      data-disabled={disabled || undefined}
      onDragOver={(event) => {
        event.preventDefault()
        if (!disabled) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const dropped = event.dataTransfer.files[0]
        if (!disabled && dropped) onFile(dropped)
      }}
    >
      <svg
        className="es-filePick__icon"
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5M12 18v-6M9.5 14.5 12 12l2.5 2.5" />
      </svg>
      <div className="es-filePick__text">
        {file ? (
          <>
            <span className="es-filePick__name">{file.name}</span>
            <span className="es-filePick__hint">{size(file.size)}</span>
          </>
        ) : (
          <>
            <span className="es-filePick__title">{title}</span>
            <span className="es-filePick__hint">
              {hint ?? 'Drop it here, or choose it from this computer.'}
            </span>
          </>
        )}
      </div>
      <label
        className="es-btn es-btn--sm es-filePick__button"
        data-disabled={disabled || undefined}
      >
        {file ? 'Choose another' : 'Choose file'}
        <input
          ref={inputRef}
          type="file"
          className="es-sr-only"
          accept={accept}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => {
            onFile(event.target.files?.[0] ?? null)
            // The same file again still counts as a choice.
            event.target.value = ''
          }}
        />
      </label>
    </div>
  )
}
