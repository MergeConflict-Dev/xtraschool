import logoUrl from '../../../../assets/logo.png'

/**
 * The ExtraSchool wordmark (DESIGN.md 6).
 *
 * Imported from `assets/` rather than copied into `public/`, so there is one
 * file and it cannot go stale. Vite fingerprints it into the build.
 *
 * NOTE: `assets/logo.png` is a WebP file with a .png extension. Browsers
 * sniff the bytes, so it renders, and the import works — but anything that
 * trusts the extension (an icon pipeline, electron-builder, Pillow) will
 * refuse it. Worth renaming at some point; not worth breaking every existing
 * reference for today.
 *
 * `width` and `height` are the intrinsic 217 × 51, scaled by CSS. Without
 * them the header reflows when the image arrives, which on a cold load is
 * the first thing anybody sees the page do.
 */
export function Logo({ size = 'sign-in' }: { size?: 'header' | 'sign-in' }) {
  return (
    <img
      src={logoUrl}
      alt="ExtraSchool"
      width={217}
      height={51}
      className={size === 'header' ? 'es-logo es-logo--header' : 'es-logo'}
    />
  )
}
