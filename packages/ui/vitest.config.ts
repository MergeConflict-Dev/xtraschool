import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // The stylesheet is not processed. These tests assert behaviour and
    // structure -- focus order, aria wiring, what a blur does to a value.
    // Asserting computed styles in jsdom proves only that jsdom parsed the
    // CSS; SH-010's screenshots are what will actually catch a visual
    // regression.
    // tsc --build emits the test files to dist/ alongside everything else,
    // so without this the whole suite runs twice -- once from source and
    // once from stale compiled output that nothing recompiles on a watch.
    exclude: ['**/node_modules/**', '**/dist/**'],
    css: false,
    restoreMocks: true,
    clearMocks: true,
  },
})
