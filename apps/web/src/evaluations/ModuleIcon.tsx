/**
 * A pencil for drawing, a pen nib for handwriting.
 *
 * Used on the tile beside a contest's name and on the cards that choose
 * between the two, so the same picture means the same module everywhere.
 */
export function ModuleIcon({ module, size = 22 }: { module: string; size?: number }) {
  return module === 'handwriting' ? (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        d="M12 3l5 5-3 9H10L7 8l5-5zM12 3v8m0 0a1.5 1.5 0 100 3 1.5 1.5 0 000-3zM9 20h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        d="M4 20l1-4L16 5a2.1 2.1 0 013 3L8 19l-4 1zM14 7l3 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
