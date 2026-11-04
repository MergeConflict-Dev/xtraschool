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

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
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
  },
})
