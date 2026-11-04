import { useCallback, useEffect, useState } from 'react'

/**
 * DESIGN.md 2.1: "Light mode is the default; a header toggle switches and
 * remembers the choice."
 *
 * Light is therefore what you get with no attribute set -- not whatever the
 * operating system prefers. `system` is the opt-in third state for people
 * who do want the OS honoured; the toggle cycles light -> dark -> system.
 */
export type Theme = 'light' | 'dark' | 'system'

export const THEMES: readonly Theme[] = ['light', 'dark', 'system']

const STORAGE_KEY = 'extraschool:theme'
const DEFAULT_THEME: Theme = 'light'

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark' || value === 'system'
}

/**
 * Storage is wrapped because it throws rather than returning null in more
 * places than people expect: a private window with site data blocked, an
 * Electron renderer loaded from file:// with an opaque origin, and any
 * browser where the user has disabled storage for the origin. An unguarded
 * read there takes the whole app down on first paint.
 */
export function readStoredTheme(): Theme | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return isTheme(stored) ? stored : null
  } catch {
    return null
  }
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // The choice will not survive a reload. That is a worse experience,
    // not a broken one, and it is not worth an error the user cannot act on.
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme)
}

/**
 * An inline script for the host page's <head>, before any stylesheet.
 *
 * Without it there is a flash: the page paints light, then React mounts,
 * reads storage and repaints dark. The flash is brief and extremely
 * noticeable, and it happens on every single load for every dark-mode user.
 *
 *   <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
 */
export const themeBootstrapScript = `(function(){try{var t=localStorage.getItem('${STORAGE_KEY}');if(t==='light'||t==='dark'||t==='system'){document.documentElement.setAttribute('data-theme',t);return}}catch(e){}document.documentElement.setAttribute('data-theme','${DEFAULT_THEME}')})()`

/**
 * The theme, and a setter that persists it.
 *
 * The initial state is read lazily rather than in an effect so the first
 * render already matches what the bootstrap script put on <html> -- an
 * effect would render the toggle in the wrong position for one frame.
 */
export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void } {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof document === 'undefined') return DEFAULT_THEME
    const attribute = document.documentElement.getAttribute('data-theme')
    if (isTheme(attribute)) return attribute
    return readStoredTheme() ?? DEFAULT_THEME
  })

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next)
    storeTheme(next)
  }, [])

  return { theme, setTheme }
}
