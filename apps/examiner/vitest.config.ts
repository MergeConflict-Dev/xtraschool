import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    // Node is the default because most of what is tested here is the main
    // process. A renderer test opts out per file with
    //
    //   // @vitest-environment jsdom
    //
    // rather than splitting the suite into two projects, which would mean
    // two configs and two commands for the sake of one line per file.
    //
    // There is no global setupFiles for the same reason: jest-dom's matchers
    // and testing-library's cleanup need a document, and loading them into
    // the Node tests would break them. A renderer test imports
    // ./renderer/test-setup for itself.
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // tsc --build emits the test files to dist/ as part of typechecking, and
    // the default include would then run every test twice — once from source
    // and once from a stale compiled copy. Same trap as packages/ui.
    exclude: ['**/node_modules/**', '**/dist/**', '**/out/**'],
    restoreMocks: true,
    clearMocks: true,
  },
})
