import { app, session, shell, type WebContents } from 'electron'

import { headerCsp } from '../shared/csp'

/**
 * Everything that makes this app refuse to do something.
 *
 * The threat model is not an attacker on the examiner's machine — it is the
 * app loading something it should not and running it with desktop privileges.
 * Every rule below is a default-deny with a narrow hole, because the opposite
 * shape (allow, with a blocklist) fails open the first time something new
 * appears.
 */

const DEV_SERVER = process.env['ELECTRON_RENDERER_URL']

/** Applied to the default session, so it covers every window the app opens —
 *  including the overlay EX-010 adds, without that task having to remember. */
export function hardenSession(): void {
  // Production also carries this as a meta tag in index.html, because
  // onHeadersReceived does not fire for file:// — see shared/csp.ts.
  const csp = headerCsp(DEV_SERVER)

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    })
  })

  // Nothing here needs a camera, a microphone, the clipboard or a location.
  // Audio *output* is not a permission, so playing a word is unaffected.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    console.warn(`[security] denied permission request: ${permission}`)
    callback(false)
  })

  session.defaultSession.setPermissionCheckHandler(() => false)
}

function isInternal(target: string): boolean {
  if (DEV_SERVER && target.startsWith(DEV_SERVER)) return true
  return target.startsWith('file://')
}

/**
 * Applied to every WebContents the app ever creates, via web-contents-created
 * rather than per window. A guard that has to be remembered at each call site
 * is a guard that will be forgotten at one of them.
 */
export function installNavigationGuards(): void {
  app.on('web-contents-created', (_event, contents: WebContents) => {
    // The app is three windows and no links. Anything asking for a new window
    // is either a mistake or an injection; external https goes to the real
    // browser, where it is the browser's problem and not ours.
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://')) void shell.openExternal(url)
      else console.warn(`[security] blocked window.open: ${url}`)
      return { action: 'deny' }
    })

    contents.on('will-navigate', (event, url) => {
      if (isInternal(url)) return
      event.preventDefault()
      console.warn(`[security] blocked navigation: ${url}`)
      if (url.startsWith('https://')) void shell.openExternal(url)
    })

    // A renderer that tries to attach a webview is not our renderer.
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      console.warn('[security] blocked webview attach')
    })
  })
}
