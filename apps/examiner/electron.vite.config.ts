import { resolve } from 'node:path'

import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'

import { META_CSP } from './src/shared/csp'

/**
 * Injects the content security policy into index.html, build only.
 *
 * It is not written into the HTML by hand because the dev server needs a
 * looser policy and a static tag cannot be both — and because in production
 * the renderer loads over file://, where response headers do not apply and
 * this meta tag is the only policy in force.
 */
function cspPlugin(): Plugin {
  return {
    name: 'extraschool-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '</head>',
        `  <meta http-equiv="Content-Security-Policy" content="${META_CSP}" />\n  </head>`,
      )
    },
  }
}

/**
 * The portal address, fixed at build time.
 *
 * A packaged app has no sensible default to fall back on -- it is installed
 * on a machine nobody configures, so if the address is not inside the
 * installer there is nowhere else for it to come from. This is the "bakes
 * the real address in at package time" that src/main/config.ts refers to.
 *
 * Read at build time from the same variable that overrides it at runtime, so
 * there is one name to remember:
 *
 *   EXAMINER_PORTAL_URL=https://... pnpm --filter @extraschool/examiner package
 *
 * Left unset, this stays empty and a packaged build behaves exactly as it did
 * before: every call fails with NotConfiguredError and a message that says
 * so, which is still better than a placeholder that fails like a network
 * fault and costs somebody an afternoon on their wifi.
 */
const BAKED_PORTAL_URL = JSON.stringify(process.env.EXAMINER_PORTAL_URL?.trim() ?? '')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: {
      __BAKED_PORTAL_URL__: BAKED_PORTAL_URL,
    },
  },

  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        output: {
          // A sandboxed preload cannot be an ES module, and the sandbox is
          // worth more than matching the main process's format. `.cjs` makes
          // it unambiguous under this package's "type": "module".
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },

  renderer: {
    plugins: [react(), cspPlugin()],
    build: {
      rollupOptions: {
        // Two entries, two windows. The examiner card (EX-010) is its own
        // BrowserWindow because setContentProtection needs an HWND, so it
        // needs its own HTML document and its own React root -- it cannot
        // be a route inside the stage.
        input: {
          index: resolve(import.meta.dirname, 'src/renderer/index.html'),
          overlay: resolve(import.meta.dirname, 'src/renderer/overlay.html'),
        },
      },
    },
  },
})
