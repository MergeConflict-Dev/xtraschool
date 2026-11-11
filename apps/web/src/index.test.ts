import { themeBootstrapScript } from '@extraschool/ui'
import { describe, expect, it } from 'vitest'

// ?raw rather than node:fs, so this test needs no Node types in a project
// that is otherwise browser-only — and reads the file through the same
// pipeline that serves it.
import html from '../index.html?raw'

/**
 * index.html carries a copy of the theme bootstrap, because it has to run
 * before any module does and so cannot import one. A copy that drifts is
 * silent: the page keeps working and simply flashes the wrong theme on every
 * load, which is exactly the thing the script exists to prevent.
 */
describe('the inline theme bootstrap', () => {
  it('is byte-for-byte the script packages/ui exports', () => {
    expect(html).toContain(themeBootstrapScript)
  })

  it('runs before the module bundle', () => {
    expect(html.indexOf(themeBootstrapScript)).toBeLessThan(html.indexOf('src/main.tsx'))
  })

  it('leaves a usable default on <html> for a browser with no stored choice', () => {
    expect(html).toMatch(/<html[^>]*data-theme="light"/)
  })
})
