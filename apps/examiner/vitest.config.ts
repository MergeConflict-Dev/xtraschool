import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Main-process code: Node, not jsdom. The renderer has no tests yet;
    // when it does they will need their own environment.
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // tsc --build emits the test files to dist/ as part of typechecking, and
    // the default include would then run every test twice — once from source
    // and once from a stale compiled copy. Same trap as packages/ui.
    exclude: ['**/node_modules/**', '**/dist/**', '**/out/**'],
  },
})
