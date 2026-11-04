import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyTheme, readStoredTheme, storeTheme, themeBootstrapScript, useTheme } from './theme'

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  window.localStorage.clear()
})

describe('theme', () => {
  it('defaults to light, as DESIGN.md says', () => {
    // Not the operating system preference. The prototype follows the OS;
    // the document says light is the default and the toggle remembers the
    // choice, so `system` is an opt-in third state rather than the start.
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('light')
  })

  it('starts from what is already on the html element', () => {
    // The bootstrap script sets the attribute before React exists. Reading
    // it lazily means the toggle renders in the right position on the
    // first frame instead of flipping after an effect.
    document.documentElement.setAttribute('data-theme', 'dark')
    const { result } = renderHook(() => useTheme())
    expect(result.current.theme).toBe('dark')
  })

  it('remembers the choice', () => {
    const { result } = renderHook(() => useTheme())
    act(() => {
      result.current.setTheme('dark')
    })

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(readStoredTheme()).toBe('dark')
  })

  it('ignores a stored value that is not a theme', () => {
    window.localStorage.setItem('extraschool:theme', 'neon')
    expect(readStoredTheme()).toBeNull()
  })

  it('survives storage that throws', () => {
    // A private window with site data blocked, or an Electron renderer on
    // an opaque file:// origin, throws here rather than returning null. An
    // unguarded read takes the whole app down on first paint.
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied')
    })

    expect(readStoredTheme()).toBeNull()
    expect(() => {
      storeTheme('dark')
    }).not.toThrow()

    getItem.mockRestore()
    setItem.mockRestore()
  })

  it('applies a theme to the document element', () => {
    applyTheme('system')
    expect(document.documentElement.getAttribute('data-theme')).toBe('system')
  })

  it('ships a bootstrap script that cannot throw', () => {
    // It runs before any error handling exists, in the document head. If
    // it throws, the page is blank.
    expect(themeBootstrapScript).toContain('catch')
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(themeBootstrapScript) as () => void
    expect(() => {
      run()
    }).not.toThrow()
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  })
})
