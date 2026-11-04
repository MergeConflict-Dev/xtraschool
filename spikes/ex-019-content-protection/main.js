// EX-019 — does setContentProtection actually hide the examiner card?
//
// Throwaway. Nothing here is meant to survive into apps/examiner; EX-010
// builds the real overlay. This exists to answer one question before thirteen
// days of work are built on the assumption that the answer is yes.
//
// The test is deliberately a control and a treatment, overlapping:
//
//   STAGE  a normal window. MUST appear in the share.
//   CARD   frameless, always-on-top, protected. MUST NOT appear.
//
// The card sits on top of the stage, covering a strip of numbered stripes.
// That overlap is the whole point, because it separates three outcomes that
// a side-by-side layout would blur together:
//
//   you can read the stripes through it  ->  excluded from capture. Works.
//   a black rectangle covers them        ->  WDA_MONITOR fallback. Windows
//                                            too old. Does not leak the word,
//                                            but puts an obvious black box on
//                                            the shared screen.
//   you can read the card                ->  no protection at all.
//
// A spike that only checks "is the card missing" reads the second case as a
// pass, and the third as a pass if the window happened to be behind something.

const { app, BrowserWindow, globalShortcut, desktopCapturer, screen, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

// With ELECTRON_RUN_AS_NODE set — VSCode's extension host exports it, and
// every terminal it spawns inherits it — electron.exe runs as plain Node and
// the require above yields a path string, so every binding here is undefined.
// `pnpm start` goes through run.js, which clears it. Someone running
// `electron .` by hand deserves the reason rather than a null dereference.
if (!app) {
  console.error('[EX-019] Electron started in Node mode (ELECTRON_RUN_AS_NODE is set).')
  console.error('[EX-019] Use `pnpm start`, or unset the variable and retry.')
  process.exit(1)
}

const CARD = { width: 460, height: 300 }
const STAGE = { width: 1200, height: 760 }

let stage = null
let card = null
let protectionOn = true

// Windows 10 2004 is build 19041. Below that, setContentProtection silently
// degrades to WDA_MONITOR rather than failing, so the build number is the
// only way to predict which of the three outcomes to expect.
const build = Number(os.release().split('.')[2] ?? 0)
const platform = {
  release: os.release(),
  build,
  supportsExclusion: process.platform === 'win32' && build >= 19041,
  isWindows: process.platform === 'win32',
}

function createWindows() {
  const area = screen.getPrimaryDisplay().workAreaSize
  const stageX = Math.round((area.width - STAGE.width) / 2)
  const stageY = Math.round((area.height - STAGE.height) / 2)

  stage = new BrowserWindow({
    ...STAGE,
    x: stageX,
    y: stageY,
    backgroundColor: '#0b0d13',
    title: 'EX-019 — student stage (control)',
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  stage.loadFile(path.join(__dirname, 'stage.html'))

  // Centred over the stage, covering the stripes. Not beside it — see the
  // comment at the top of this file.
  card = new BrowserWindow({
    ...CARD,
    x: stageX + Math.round((STAGE.width - CARD.width) / 2),
    y: stageY + Math.round((STAGE.height - CARD.height) / 2) + 40,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    backgroundColor: '#171a23',
    title: 'EX-019 — examiner card (protected)',
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  card.loadFile(path.join(__dirname, 'card.html'))

  // 'screen-saver' is the highest level Electron offers. A lower one lets a
  // full-screen Teams or Zoom window cover the card, which would look like a
  // pass while proving nothing. EX-010 will want this same level.
  card.setAlwaysOnTop(true, 'screen-saver')
  card.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  applyProtection()

  card.webContents.once('did-finish-load', pushState)
  stage.webContents.once('did-finish-load', pushState)
}

function applyProtection() {
  card.setContentProtection(protectionOn)
}

function pushState() {
  const payload = JSON.stringify({ ...platform, protectionOn })
  for (const win of [stage, card]) {
    if (win && !win.isDestroyed()) {
      win.webContents.executeJavaScript(`window.setState(${payload})`).catch(() => {})
    }
  }
}

function toggle() {
  protectionOn = !protectionOn
  applyProtection()
  pushState()
  console.log(`[EX-019] content protection ${protectionOn ? 'ON' : 'OFF'}`)
}

// A capture taken the way a Chromium-based app takes one. Fast signal, not
// the verdict: Teams and Zoom use their own capture paths and only they can
// answer for themselves. This is here so a broken test setup is obvious in
// ten seconds rather than after a meeting has been booked.
async function selfTest() {
  const display = screen.getPrimaryDisplay()
  const { width, height } = display.size

  // The docs say the change takes effect with the next desktop composition,
  // not when the call returns. Capturing immediately after a toggle can catch
  // the previous frame.
  await new Promise((resolve) => setTimeout(resolve, 400))

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
  })
  if (sources.length === 0) {
    console.error('[EX-019] no screen sources returned')
    return
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(__dirname, `capture-${protectionOn ? 'on' : 'off'}-${stamp}.png`)
  fs.writeFileSync(file, sources[0].thumbnail.toPNG())
  console.log(`[EX-019] wrote ${file}`)

  // Not in autotest: Explorer opens in front of the stage and lands in the
  // next capture, covering the stripes the test is there to read.
  if (!process.env.EX019_AUTOTEST) shell.showItemInFolder(file)
}

app.whenReady().then(() => {
  createWindows()

  globalShortcut.register('CommandOrControl+Shift+P', toggle)
  globalShortcut.register('CommandOrControl+Shift+T', () => {
    selfTest().catch((err) => console.error('[EX-019] self-test failed', err))
  })
  globalShortcut.register('CommandOrControl+Shift+Q', () => app.quit())

  console.log(`[EX-019] ${os.release()} (build ${build})`)
  console.log(
    platform.supportsExclusion
      ? '[EX-019] build supports WDA_EXCLUDEFROMCAPTURE — expect the card to vanish from captures'
      : '[EX-019] build predates Windows 10 2004 — expect a BLACK RECTANGLE, not a clean exclusion',
  )
  console.log('[EX-019] Ctrl+Shift+P toggle · Ctrl+Shift+T self-test capture · Ctrl+Shift+Q quit')

  // EX019_AUTOTEST=1 captures protected, then unprotected, then quits. Two
  // files to compare, no hotkeys, and repeatable — EX-018 has to run this
  // verification again after the real overlay exists.
  if (process.env.EX019_AUTOTEST) {
    setTimeout(async () => {
      await selfTest()
      toggle()
      await selfTest()
      app.quit()
    }, 2500)
  }
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => app.quit())
