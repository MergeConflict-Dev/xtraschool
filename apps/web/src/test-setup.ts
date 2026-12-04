import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { dismissAllToasts } from '@extraschool/ui'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
  // The toast store is module-level, so a toast raised in one test is still
  // on screen in the next one unless it is cleared. Same reason as
  // packages/ui's own setup file.
  dismissAllToasts()
  // The theme is written to <html> and to localStorage, and neither is
  // undone by unmounting. Without this, a test that switches to dark leaves
  // every later test rendering dark.
  document.documentElement.removeAttribute('data-theme')
  window.localStorage.clear()
})

// jsdom lays nothing out, so it has no scrollIntoView; the searchable
// select calls it to keep the active option in view.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {}
}
