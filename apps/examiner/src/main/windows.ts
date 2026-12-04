import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'

/**
 * Window management.
 *
 * EX-001 creates one window, the stage. EX-010 adds the examiner overlay as a
 * second frameless always-on-top BrowserWindow with setContentProtection(true)
 * — it has to be its own window, because SetWindowDisplayAffinity takes an
 * HWND and a styled div inside the stage does not have one. That constraint
 * comes from the OS, not from a preference, so the two-window shape here is
 * not negotiable later.
 */

// electron-vite emits main as ESM and preload as CommonJS. The preload has to
// be CJS because a sandboxed preload cannot be an ES module, and the sandbox
// is worth more than the consistency.
const PRELOAD = join(import.meta.dirname, '../preload/index.cjs')

const DEV_SERVER = process.env['ELECTRON_RENDERER_URL']

let stage: BrowserWindow | null = null

/**
 * What the title bar and the taskbar say.
 *
 * Read at window-creation time rather than held in a constant: `app.setName`
 * runs in main/index.ts, and a constant evaluated when this module is first
 * imported could be read before it.
 */
function titleFor(): string {
  return `${app.getName()} ${app.getVersion()}`
}

/**
 * The stage, or null before it exists.
 *
 * Held here rather than passed around because the overlay (EX-010) needs to
 * know which display is being shared, and `registerIpc` runs before the
 * stage is created. Looking it up with `getAllWindows()[0]` would work until
 * the overlay opened and then start returning whichever window Electron
 * listed first.
 */
export function stageWindow(): BrowserWindow | null {
  return stage && !stage.isDestroyed() ? stage : null
}

export function createStageWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    // The stage is dark; without this the frame paints white for a moment on
    // open, which on a shared screen reads as a flash in front of the room.
    backgroundColor: '#0b0d13',
    show: false,
    // app.getName(), not the name spelled out: it is set from this build's
    // identity in main/index.ts, so a staging window says so in its title bar
    // and in the taskbar, which is the whole point of installing the two side
    // by side.
    //
    // With the version on the end, because the first question asked of an
    // examiner on the phone is which build they are running, and the only
    // answers before this were to open the About box or to read it off
    // Add or remove programs while the app was in front of them. It is the
    // same string `app.getVersion()` gives the updater and the audio-cache
    // check, which is stamped from the release tag.
    title: titleFor(),
    webPreferences: {
      preload: PRELOAD,
      // The three that matter, stated rather than inherited. They are the
      // current defaults; a future Electron changing one of them silently
      // should not be able to change this app.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Nothing in this app is a spelling word the renderer should be able to
      // read off the filesystem.
      allowRunningInsecureContent: false,
      // The exam clock keeps running when the examiner alt-tabs to Teams.
      backgroundThrottling: false,
    },
  })

  // Shown on ready-to-show rather than immediately, so the first paint is the
  // app and not an empty frame.
  win.once('ready-to-show', () => win.show())

  // Electron hands the window title to the page by default, and
  // renderer/index.html has a <title>. So the title set above survived only
  // until the first paint, and then the document replaced it -- which went
  // unnoticed because the two strings happened to match. A staging build
  // never did say "(Staging)" in its title bar, whatever the comment above
  // claimed, and a version appended here would have lasted a few hundred
  // milliseconds. The title is main's to decide: it is the one place that
  // knows which app this is and what version it was stamped with.
  win.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  // Defence in depth: the guards in security.ts cover this too, but a window
  // that opens its own popups is worth refusing at the window as well.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Renderer warnings and errors reach the main process log, which is the one
  // an examiner can send us. A CSP violation or a failed import otherwise
  // appears only in devtools nobody has open, and the window just sits there
  // blank. Info and debug are left out: those are noise, and this log will
  // carry a child's name once sessions are real.
  win.webContents.on('console-message', (details) => {
    if (details.level === 'warning' || details.level === 'error') {
      console.warn(`[renderer:${details.level}] ${details.message}`)
    }
  })

  stage = win
  win.on('closed', () => {
    if (stage === win) stage = null
  })

  if (DEV_SERVER) {
    void win.loadURL(DEV_SERVER)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }

  return win
}
