import { app, net } from 'electron'

import type { AuthState } from '../../shared/auth'
import { createApiClient } from '../api/client'
import { portalBaseUrl } from '../config'
import { loadDevice } from './device'
import { AuthService } from './service'
import { secureSessionStore } from './store'

/**
 * Builds the real AuthService: Electron's network stack, safeStorage, and the
 * device record from the user data folder. Everything interesting lives in
 * service.ts, which knows about none of those.
 */
export function createAuthService(onChange: (state: AuthState) => void): AuthService {
  const device = loadDevice(app.getPath('userData'))
  const baseUrl = portalBaseUrl()

  if (!baseUrl) {
    console.warn('[auth] no portal address configured; set EXAMINER_PORTAL_URL to sign in')
  }

  const api = createApiClient({
    baseUrl,
    // net.fetch, not the global. Chromium's stack honours the Windows proxy
    // settings and the Windows certificate store, which is what a school or
    // district network with a TLS-inspecting proxy needs. Node's fetch sees
    // neither and fails with a certificate error no examiner can act on.
    fetch: (url, init) => net.fetch(url, init),
  })

  return new AuthService({ api, store: secureSessionStore, device, onChange })
}

export { AuthService } from './service'
