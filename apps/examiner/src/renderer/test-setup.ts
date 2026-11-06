import '@testing-library/jest-dom/vitest'

import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

/**
 * Imported for its side effects by every renderer test, rather than wired up
 * as a global setupFile: most tests in this app run in Node, where neither
 * jest-dom's matchers nor cleanup has a document to work on.
 */
afterEach(() => {
  cleanup()
})
