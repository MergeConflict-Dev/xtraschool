import logoUrl from '../../../../assets/logo-wordmark.png'

/**
 * The ExtraSchool wordmark (DESIGN.md 6).
 *
 * Imported from `assets/` rather than copied into `public/`, so there is one
 * file and it cannot go stale. Vite fingerprints it into the build.
 *
 * **This is the dark-text variant.** The artwork as supplied has "Extra" in
 * orange and "School!" in white, for dark backgrounds — on this off-white
 * page it read as "Extra" followed by nothing. `logo-wordmark-reverse.png`
 * is the original, for anywhere dark enough to carry it.
 *
 * `width` and `height` are the intrinsic size, scaled by CSS. Without them
 * the header reflows when the image arrives, which on a cold load is the
 * first thing anybody sees the page do.
 */
export function Logo({ size = 'sign-in' }: { size?: 'header' | 'sign-in' }) {
  return (
    <img
      src={logoUrl}
      alt="ExtraSchool"
      width={520}
      height={95}
      className={size === 'header' ? 'es-logo es-logo--header' : 'es-logo'}
    />
  )
}
