import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * The portal (PT-047).
 *
 * In development the portal and the API are two origins, so `/api` is
 * proxied rather than called cross-origin. That is not only convenience:
 * the session cookie is SameSite=Lax, and a cross-origin XHR does not send
 * a Lax cookie — sign-in would appear to work and every request after it
 * would come back 401. Through the proxy the browser sees one origin, which
 * is also what staging and production look like, where Firebase Hosting
 * rewrites /api to Cloud Run (ADR 0008).
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8000',
        changeOrigin: false,
      },
    },
  },
  build: {
    // The budget in DEVELOPMENT.md 5 is 250 kB gzipped for the first load.
    // Warn well before that: the limit is on what the browser downloads
    // first, and this threshold counts an uncompressed chunk.
    chunkSizeWarningLimit: 600,
    sourcemap: true,
  },
})
