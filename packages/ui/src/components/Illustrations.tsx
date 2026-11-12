/**
 * Module illustrations (honey-style-guide section 5).
 *
 * Flat cartoon SVG with a 2px dark outline, drawn to sit on a white tile.
 * Components rather than image files for three reasons: the desktop app's
 * CSP is tight and an inline SVG needs no `img-src` at all, there is no
 * binary to keep in step across two bundlers, and they stay sharp at the
 * sizes the guide asks for (60px on a tile, larger on a hero).
 *
 * Decorative by default: a card already names the module in text beside
 * them, so repeating it to a screen reader is noise. Pass a `title` only
 * where the illustration is the only label.
 */

const OUTLINE = '#1c1b18'

export interface IllustrationProps {
  size?: number
  /** Supply only when the picture is the sole label for its control. */
  title?: string
}

function a11y(title: string | undefined) {
  return title
    ? ({ role: 'img', 'aria-label': title } as const)
    : ({ 'aria-hidden': true, focusable: false } as const)
}

/** Spell Bee. A tilted bee: striped body, blue wings, curly antennae. */
export function BeeIllustration({ size = 60, title }: IllustrationProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" {...a11y(title)}>
      <g
        transform="rotate(-12 32 32)"
        stroke={OUTLINE}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {/* Antennae first, so the head overlaps where they meet it. */}
        <path d="M24 19c-2-4-6-5-8-9" />
        <path d="M31 17c0-4 2-7 5-9" />
        <circle cx="15.5" cy="9.5" r="2.2" fill={OUTLINE} />
        <circle cx="36.5" cy="7.5" r="2.2" fill={OUTLINE} />

        {/* Wings behind the body. */}
        <ellipse cx="25" cy="23" rx="11" ry="7.5" fill="#bfe3ff" stroke="#2b5c8a" />
        <ellipse cx="41" cy="26" rx="10" ry="7" fill="#bfe3ff" stroke="#2b5c8a" />

        {/* Body, with the stripes clipped to it so they cannot bleed past. */}
        <ellipse cx="33" cy="37" rx="17" ry="12.5" fill="#ffc93c" />
        <clipPath id="es-bee-body">
          <ellipse cx="33" cy="37" rx="17" ry="12.5" />
        </clipPath>
        <g clipPath="url(#es-bee-body)">
          <path d="M31 24v26" strokeWidth="5" stroke={OUTLINE} />
          <path d="M41 24v26" strokeWidth="5" stroke={OUTLINE} />
        </g>

        {/* Stinger. */}
        <path d="M50 37l6 2-6 2z" fill={OUTLINE} />

        {/* Head over the body's left edge. */}
        <circle cx="19" cy="31" r="9" fill={OUTLINE} stroke="none" />
        <circle cx="16" cy="29" r="2.6" fill="#ffffff" stroke="none" />
        <circle cx="22.5" cy="29.5" r="2.6" fill="#ffffff" stroke="none" />
        <path d="M16 35.5c2 2 5 2 7 0" stroke="#ffc93c" strokeWidth="2" />
      </g>
    </svg>
  )
}

/** Evaluation. A marked sheet with a pencil and a gold star sticker. */
export function EvaluationIllustration({ size = 60, title }: IllustrationProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" {...a11y(title)}>
      <g stroke={OUTLINE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {/* The sheet, tilted so it reads as paper rather than a panel. */}
        <g transform="rotate(-8 30 32)">
          <rect x="12" y="10" width="34" height="44" rx="4" fill="#ffffff" />
          <path d="M19 20h16M19 27h20" stroke="#9c998f" />
          {/* Three marks a person made: a correction, a note, a tick. */}
          <path d="M19 35c3-4 6 4 9 0s6 4 9 0" stroke="#ff6b8a" />
          <circle cx="21" cy="45" r="2.6" fill="#5b8cff" stroke="#2b4a9a" />
          <path d="M28 45l4 4 8-9" stroke="#1fa971" strokeWidth="3" />
        </g>

        {/* Pencil across the lower right, pointing at the sheet. */}
        <g transform="rotate(38 46 40)">
          <rect x="41" y="20" width="10" height="26" rx="2" fill="#ffb020" />
          <path d="M41 46l5 8 5-8z" fill="#f7e2bd" />
          <path d="M44 52l2 2 2-2" fill={OUTLINE} stroke="none" />
          <rect x="41" y="13" width="10" height="7" rx="2.5" fill="#ff8fa3" />
        </g>

        {/* Star sticker, top right, overlapping the sheet's corner. */}
        <path
          d="M47 6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"
          fill="#ffd23f"
        />
      </g>
    </svg>
  )
}
