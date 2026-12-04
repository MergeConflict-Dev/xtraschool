import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { dismissAllToasts } from './components/Toast'

afterEach(() => {
  cleanup()
  // The toast store is module-level, which is what makes toast() callable
  // from anywhere -- and what makes it leak between tests if nobody clears
  // it. A toast raised in one test would otherwise still be on screen in
  // the next one.
  dismissAllToasts()
})

// jsdom lays nothing out, so it has no scrollIntoView; the searchable
// select calls it to keep the active option in view.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {}
}
