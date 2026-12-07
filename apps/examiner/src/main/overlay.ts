import { join } from 'node:path'
import { BrowserWindow, screen } from 'electron'

import { IpcChannel } from '../shared/ipc'
import type { DisplaySummary, OverlayCard, OverlayCorner, OverlayState } from '../shared/overlay'
import type { SessionView } from '../shared/exam'
import { supportsContentProtection } from './platform'

/**
 * The examiner's card (EX-010).
 *
 * This is the feature the product rests on. Examiners run their own Teams or
 * Zoom call and share their screen; the students see the stage, and the
 * examiner has to see the word, its spelling and its meaning without any of
 * that reaching the share.
 *
 * It is a separate BrowserWindow and cannot be anything else.
 * `setContentProtection(true)` ends in `SetWindowDisplayAffinity`, which
 * takes an HWND. A styled div inside the stage does not have one, so no
 * amount of CSS can produce this behaviour. The two-window shape is imposed
 * by the operating system.
 *
 * Microsoft is explicit that the API is not a security feature and published
 * bypasses exist. The threat model is an honest examiner sharing a screen,
 * not an adversary trying to capture the window, and nothing here should
 * claim more than that.
 */

const PRELOAD = join(import.meta.dirname, '../preload/index.cjs')
const DEV_SERVER = process.env['ELECTRON_RENDERER_URL']

const WIDTH = 460
const HEIGHT = 300

/**
 * How far the corners may take it.
 *
 * Narrower than MIN and the word wraps; wider than MAX and the card stops
 * being a card and starts being a second window over the share. The
 * examiner is resizing this to fit beside Teams, not to fill a screen.
 */
const MIN_WIDTH = 360
const MIN_HEIGHT = 220
const MAX_WIDTH = 900
const MAX_HEIGHT = 720
/** Clear of the taskbar and of the stage's own chrome. */
const MARGIN = 28

let overlay: BrowserWindow | null = null
let lastCard: OverlayCard | null = null

export function overlayState(): OverlayState {
  const open = overlay !== null && !overlay.isDestroyed()
  return {
    open,
    protected: supportsContentProtection(),
    displayId: open && overlay !== null ? screen.getDisplayMatching(overlay.getBounds()).id : null,
  }
}

/**
 * Create the card, or return the one that exists.
 *
 * Called when a session starts, not at app launch: a window with no word in
 * it is a window an examiner can leave lying on a shared screen, and the
 * only thing it can be doing between sessions is confusing somebody.
 */
export function openOverlay(stage: BrowserWindow | null): BrowserWindow {
  if (overlay && !overlay.isDestroyed()) return overlay

  overlay = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    ...cornerOf(stage),
    frame: false,
    transparent: false,
    backgroundColor: '#11141d',
    // **Not resizable by the OS, and that is what makes it corner-only.**
    // A frameless window still carries an invisible sizing border on every
    // edge, and the whole card is the drag handle -- so an examiner reaching
    // to move it mid-session caught an edge and stretched it instead, which
    // wraps the word and pushes the meaning out of sight. There is no
    // Electron option for "corners only", so the edges are turned off here
    // and four grips in the overlay renderer do the corners by hand, the
    // same way the drag is done by hand. `setBounds` still resizes it from
    // this process, which is what those grips call.
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    // Above the stage and above Teams. 'screen-saver' rather than 'normal':
    // a full-screen share in Teams or Zoom sits above a 'normal' always-on-
    // top window, which would hide the card behind the very thing it exists
    // to sit in front of.
    alwaysOnTop: true,
    skipTaskbar: true,
    // Never steals focus. The examiner is typing into the stage or clicking
    // in Teams; a card that takes focus when it updates would swallow the
    // next keystroke.
    focusable: false,
    show: false,
    title: 'Examiner card',
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  })

  overlay.setAlwaysOnTop(true, 'screen-saver')

  // The whole point. Set before the window is ever shown: the flag takes
  // effect at the next desktop composition, so setting it after a first
  // paint leaves one frame of the card capturable.
  overlay.setContentProtection(true)

  // Excluded from the capture of a window as well as of a screen, so that a
  // Teams "share this window" of the stage cannot pick it up either.
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  const url = DEV_SERVER ? `${DEV_SERVER}/overlay.html` : null
  if (url) void overlay.loadURL(url)
  else void overlay.loadFile(join(import.meta.dirname, '../renderer/overlay.html'))

  overlay.once('ready-to-show', () => {
    if (!overlay || overlay.isDestroyed()) return
    // showInactive, not show: see `focusable` above.
    overlay.showInactive()
    if (lastCard) overlay.webContents.send(IpcChannel.overlayCard, lastCard)
  })

  overlay.webContents.on('console-message', (details) => {
    if (details.level === 'warning' || details.level === 'error') {
      console.warn(`[overlay:${details.level}] ${details.message}`)
    }
  })

  overlay.on('closed', () => {
    overlay = null
  })

  return overlay
}

export function closeOverlay(): void {
  lastCard = null
  fallbackWordId = null
  if (overlay && !overlay.isDestroyed()) overlay.close()
  overlay = null
}

/** Push the card's contents. Cheap enough to call on every change. */
export function pushCard(session: SessionView | null): void {
  if (!session) {
    lastCard = null
    return
  }

  lastCard = {
    current: session.current,
    level: session.level,
    seq: session.current?.seq ?? session.asked[session.level].length,
    asked: { 1: session.asked[1].length, 2: session.asked[2].length },
    remaining: session.remaining[session.level],
    // Derived, never carried: see `fallbackWordId`.
    fellBack: session.current?.wordId === fallbackWordId,
  }

  send()
}

/**
 * Which word was read in the fallback voice, if any.
 *
 * Held as a word id rather than as a flag on the card, because the card is
 * rebuilt and pushed on every play, next and level change -- and a flag
 * would be wiped by the very play that set it. That was the bug: the note
 * appeared when the audio was served, then `playWord` pushed a fresh card a
 * moment later and took it away, and a replay never brought it back because
 * the renderer serves the second play from its own cache without asking
 * main again.
 *
 * Keyed to the word, the note simply belongs to that word: it survives
 * replays and play counts, and goes by itself when the next word is drawn.
 */
let fallbackWordId: string | null = null

/**
 * Says that a word was read in the fallback voice.
 *
 * Called when the audio is served rather than when the word is drawn,
 * because that is the moment it is known -- the file is looked for on this
 * machine and either found or synthesised.
 */
export function noteFallbackVoice(wordId: string, fellBack: boolean): void {
  if (fellBack) fallbackWordId = wordId
  else if (fallbackWordId === wordId) fallbackWordId = null
  else return

  if (!lastCard) return
  const next = lastCard.current?.wordId === fallbackWordId
  if (lastCard.fellBack === next) return
  lastCard = { ...lastCard, fellBack: next }
  send()
}

function send(): void {
  if (overlay && !overlay.isDestroyed()) {
    overlay.webContents.send(IpcChannel.overlayCard, lastCard)
  }
}

export function listDisplays(stage: BrowserWindow | null): DisplaySummary[] {
  const stageDisplay =
    stage && !stage.isDestroyed() ? screen.getDisplayMatching(stage.getBounds()) : null
  const primary = screen.getPrimaryDisplay()

  return screen.getAllDisplays().map((display, index) => ({
    id: display.id,
    label: `Screen ${index + 1} (${display.size.width}×${display.size.height})`,
    primary: display.id === primary.id,
    hasStage: stageDisplay?.id === display.id,
  }))
}

/**
 * Move the card to another display.
 *
 * The reason this exists: an examiner with a laptop and a monitor shares one
 * of them, and the card belongs on the other. Putting it there means that
 * even if content protection fails — an old build, a driver, a capture path
 * nobody tested — the word is still not on the screen being shared. It is
 * the belt to the API's braces, which is worth having for a feature
 * Microsoft documents as "not a security feature".
 */
export function moveOverlayToDisplay(displayId: number): OverlayState {
  if (!overlay || overlay.isDestroyed()) return overlayState()

  const display = screen.getAllDisplays().find((candidate) => candidate.id === displayId)
  if (!display) return overlayState()

  const { x, y, width, height } = display.workArea
  const bounds = overlay.getBounds()
  overlay.setBounds({
    x: Math.round(x + width - bounds.width - MARGIN),
    y: Math.round(y + height - bounds.height - MARGIN),
    width: bounds.width,
    height: bounds.height,
  })

  return overlayState()
}

/** Bottom-right of whichever screen the stage is on, to start with. */
function cornerOf(stage: BrowserWindow | null): { x: number; y: number } {
  const display =
    stage && !stage.isDestroyed()
      ? screen.getDisplayMatching(stage.getBounds())
      : screen.getPrimaryDisplay()

  const { x, y, width, height } = display.workArea
  return {
    x: Math.round(x + width - WIDTH - MARGIN),
    y: Math.round(y + height - HEIGHT - MARGIN),
  }
}

/** Testing seam: the module holds one window for the life of the process. */
export function __resetOverlayForTests(): void {
  overlay = null
  lastCard = null
}

/**
 * Manual dragging (EX-010).
 *
 * `-webkit-app-region: drag` does not move this window. The card is created
 * `focusable: false` so it never steals a keystroke mid-session, and on
 * Windows that means WS_EX_NOACTIVATE -- a window that is never activated is
 * never given the non-client drag Chromium's drag region relies on. The CSS
 * also swallows pointer events on whatever carries it, so the bar ended up
 * both unable to move the window and unable to report that it was tried.
 *
 * So the renderer reports pointer deltas and the position is set here. The
 * origin is captured once per drag rather than read on every move: reading
 * it back each time accumulates rounding on a scaled display and the card
 * walks away from the pointer.
 */
let dragOrigin: { x: number; y: number } | null = null

export function beginOverlayDrag(): void {
  if (!overlay || overlay.isDestroyed()) return
  // getPosition is typed as number[], so destructuring widens to
  // `number | undefined`. It always returns a pair.
  const [x = 0, y = 0] = overlay.getPosition()
  dragOrigin = { x, y }
}

export function dragOverlayBy(dx: number, dy: number): void {
  if (!overlay || overlay.isDestroyed() || !dragOrigin) return
  // Rounded: setPosition takes integers, and a fractional value on a 125%
  // display is silently floored, which drifts over a long drag.
  overlay.setPosition(Math.round(dragOrigin.x + dx), Math.round(dragOrigin.y + dy))
}

export function endOverlayDrag(): void {
  dragOrigin = null
}

let resizeOrigin: ({ corner: OverlayCorner } & Rect) | null = null

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

export function beginOverlayResize(corner: OverlayCorner): void {
  if (!overlay || overlay.isDestroyed()) return
  resizeOrigin = { corner, ...overlay.getBounds() }
}

/**
 * Resize from the corner that was grabbed.
 *
 * Measured from where the pointer went down rather than applied as a delta
 * per move, for the same reason the drag is: a pointer that outruns the
 * window would otherwise leave the two drifting apart over one gesture.
 *
 * **The edge that is not moving must not move.** Pulling the top-left makes
 * the window wider *and* moves its origin left, so x is derived from the
 * clamped width rather than from the pointer -- otherwise the far edge
 * creeps once a limit is reached and the examiner is dragging a window that
 * no longer grows but still slides.
 */
export function resizeOverlayBy(dx: number, dy: number): void {
  if (!overlay || overlay.isDestroyed() || !resizeOrigin) return
  const o = resizeOrigin
  const west = o.corner === 'nw' || o.corner === 'sw'
  const north = o.corner === 'nw' || o.corner === 'ne'

  const width = clamp(west ? o.width - dx : o.width + dx, MIN_WIDTH, MAX_WIDTH)
  const height = clamp(north ? o.height - dy : o.height + dy, MIN_HEIGHT, MAX_HEIGHT)

  overlay.setBounds({
    x: Math.round(west ? o.x + (o.width - width) : o.x),
    y: Math.round(north ? o.y + (o.height - height) : o.y),
    width: Math.round(width),
    height: Math.round(height),
  })
}

export function endOverlayResize(): void {
  resizeOrigin = null
}
