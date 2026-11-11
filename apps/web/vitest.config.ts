import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    // Everything in the portal is a component, so jsdom is the default here
    // rather than the per-file opt-in the examiner uses.
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // tsc --build emits the test files to dist/ as part of typechecking, and
    // the default include would then run every test twice — once from source
    // and once from a stale compiled copy. Same trap as packages/ui.
    exclude: ['**/node_modules/**', '**/dist/**'],
    css: false,
    restoreMocks: true,
    clearMocks: true,
  },
})
