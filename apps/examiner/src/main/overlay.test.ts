import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The examiner's card (EX-010).
 *
 * Electron is mocked: these assert the decisions this module makes about the
 * window, which is where the product's one promise lives. Whether Windows
 * then honours `setContentProtection` is EX-018's question and cannot be
 * answered without Teams and Zoom open.
 */

interface FakeWindow {
  destroyed: boolean
  shown: boolean
  bounds: { x: number; y: number; width: number; height: number }
  options: Record<string, unknown>
  setContentProtection: ReturnType<typeof vi.fn>
  setAlwaysOnTop: ReturnType<typeof vi.fn>
  setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>
  showInactive: ReturnType<typeof vi.fn>
  hide: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
  emit: (event: string) => void
}

const made: FakeWindow[] = []

function fakeWindow(options: Record<string, unknown>): FakeWindow {
  const listeners = new Map<string, () => void>()
  const win: FakeWindow = {
    destroyed: false,
    shown: false,
    bounds: { x: 0, y: 0, width: 460, height: 300 },
    options,
    setContentProtection: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(() => {
      win.shown = true
    }),
    hide: vi.fn(() => {
      win.shown = false
    }),
    close: vi.fn(() => {
      win.destroyed = true
      listeners.get('closed')?.()
    }),
    send: vi.fn(),
    emit: (event) => listeners.get(event)?.(),
  }

  return Object.assign(win, {
    isDestroyed: () => win.destroyed,
    isVisible: () => win.shown && !win.destroyed,
    getBounds: () => win.bounds,
    setBounds: (next: typeof win.bounds) => {
      win.bounds = next
    },
    loadURL: vi.fn(),
    loadFile: vi.fn(),
    once: (event: string, handler: () => void) => listeners.set(event, handler),
    on: (event: string, handler: () => void) => listeners.set(event, handler),
    webContents: { send: win.send, on: vi.fn() },
  })
}

const DISPLAYS = [
  {
    id: 1,
    size: { width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  },
  {
    id: 2,
    size: { width: 2560, height: 1440 },
    workArea: { x: 1920, y: 0, width: 2560, height: 1400 },
  },
]

vi.mock('electron', () => ({
  // A `function`, not an arrow: `new` on an arrow function throws, and the
  // module under test constructs this.
  BrowserWindow: vi.fn(function (options: Record<string, unknown>) {
    const win = fakeWindow(options)
    made.push(win)
    return win
  }),
  screen: {
    getAllDisplays: () => DISPLAYS,
    getPrimaryDisplay: () => DISPLAYS[0],
    getDisplayMatching: () => DISPLAYS[0],
  },
}))

const supports = vi.fn(() => true)
vi.mock('./platform', () => ({ supportsContentProtection: () => supports() }))

const {
  __resetOverlayForTests,
  beginOverlayResize,
  closeOverlay,
  endOverlayResize,
  listDisplays,
  moveOverlayToDisplay,
  openOverlay,
  overlayState,
  noteFallbackVoice,
  pushCard,
  resizeOverlayBy,
} = await import('./overlay')

/** The word `session()` is holding, so a test can vary one field of it. */
const WORD = {
  seq: 3,
  wordId: 'w3',
  word: 'atlas',
  meaning: 'a book of maps',
  level: 1 as const,
  plays: 2,
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    scope: 'both' as const,
    level: 1 as const,
    startedAt: '2026-11-12T09:00:00Z',
    current: WORD,
    asked: { 1: [{}, {}, {}], 2: [] },
    remaining: { 1: 17, 2: 40 },
    ...overrides,
  } as never
}

beforeEach(() => {
  made.length = 0
  supports.mockReturnValue(true)
  __resetOverlayForTests()
})

describe('the window', () => {
  it('turns content protection on', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.setContentProtection).toHaveBeenCalledWith(true)
  })

  it('turns it on before the window is ever shown', () => {
    // The flag takes effect at the next desktop composition, so setting it
    // after a first paint leaves one capturable frame of the card.
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.setContentProtection).toHaveBeenCalled()
    expect(win.showInactive).not.toHaveBeenCalled()
  })

  it('is frameless, which is what lets it sit over a share', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.options.frame).toBe(false)
  })

  it('never takes focus', () => {
    // The examiner is typing into the stage or clicking in Teams. A card
    // that grabs focus when it updates swallows the next keystroke.
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.options.focusable).toBe(false)
  })

  it('sits above a full-screen share, not merely above normal windows', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
  })

  it('stays out of the taskbar', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    expect(win.options.skipTaskbar).toBe(true)
  })

  it('runs sandboxed with no node, like every window here', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    const prefs = win.options.webPreferences as Record<string, unknown>
    expect(prefs.sandbox).toBe(true)
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.nodeIntegration).toBe(false)
  })

  it('opens one window however many times it is asked', () => {
    openOverlay(null)
    openOverlay(null)
    expect(made).toHaveLength(1)
  })
})

describe('showing the card', () => {
  it('shows without stealing focus', () => {
    // showInactive, not show: the window is focusable:false, and a card
    // that took focus would swallow the next keystroke on the stage.
    const win = openOverlay(null) as unknown as FakeWindow
    win.emit('ready-to-show')
    expect(win.showInactive).toHaveBeenCalled()
  })
})

describe('the card contents', () => {
  it('reaches the window', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    win.emit('ready-to-show')
    pushCard(session())

    const [, card] = win.send.mock.calls.at(-1) as [string, { current: { word: string } }]
    expect(card.current.word).toBe('atlas')
  })

  it('carries the counts the examiner reads off it', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    win.emit('ready-to-show')
    pushCard(session())

    const [, card] = win.send.mock.calls.at(-1) as [
      string,
      { seq: number; remaining: number; asked: Record<string, number> },
    ]
    expect(card.seq).toBe(3)
    expect(card.remaining).toBe(17)
    expect(card.asked['1']).toBe(3)
  })

  /**
   * The fallback note (moved here from the stage).
   *
   * It says the word just played had no Indian recording on this machine.
   * On the stage, the room read it too -- and a hall being told the app is
   * missing a file learns nothing it can act on, while the examiner is the
   * one who may have to explain the accent afterwards.
   */
  describe('the fallback-voice note', () => {
    it('is off until a word actually falls back', () => {
      const win = openOverlay(null) as unknown as FakeWindow
      win.emit('ready-to-show')
      pushCard(session())

      const [, card] = win.send.mock.calls.at(-1) as [string, { fellBack: boolean }]
      expect(card.fellBack).toBe(false)
    })

    it('reaches the card when one does', () => {
      const win = openOverlay(null) as unknown as FakeWindow
      win.emit('ready-to-show')
      pushCard(session())
      noteFallbackVoice('w3', true)

      const [, card] = win.send.mock.calls.at(-1) as [string, { fellBack: boolean }]
      expect(card.fellBack).toBe(true)
    })

    it('survives the play that caused it', () => {
      // The bug this pins: `playWord` pushes a fresh card the instant the
      // sound starts -- the same instant the fallback becomes known -- so a
      // note carried on the card was wiped by the play that set it.
      const win = openOverlay(null) as unknown as FakeWindow
      win.emit('ready-to-show')
      pushCard(session())
      noteFallbackVoice('w3', true)
      pushCard(session({ current: { ...WORD, plays: 3 } }))

      const [, card] = win.send.mock.calls.at(-1) as [string, { fellBack: boolean }]
      expect(card.fellBack).toBe(true)
    })

    it('clears on the next word, rather than standing over it', () => {
      // A warning left up would have the examiner distrusting audio that is
      // perfectly fine, two words later.
      const win = openOverlay(null) as unknown as FakeWindow
      win.emit('ready-to-show')
      pushCard(session())
      noteFallbackVoice('w3', true)
      pushCard(session({ current: { ...WORD, seq: 4, wordId: 'w4' } }))

      const [, card] = win.send.mock.calls.at(-1) as [string, { fellBack: boolean }]
      expect(card.fellBack).toBe(false)
    })

    it('is forgotten with the session, not left for the next child', () => {
      openOverlay(null)
      pushCard(session())
      noteFallbackVoice('w3', true)
      closeOverlay()

      const win = openOverlay(null) as unknown as FakeWindow
      win.emit('ready-to-show')
      pushCard(session())

      const [, card] = win.send.mock.calls.at(-1) as [string, { fellBack: boolean }]
      expect(card.fellBack).toBe(false)
    })

    it('does nothing before a card exists, which is the pre-flight', () => {
      // speakPhrase goes through the same audio path with no session behind
      // it, so this is called with no card to annotate.
      expect(() => noteFallbackVoice('w3', true)).not.toThrow()
    })
  })

  it('arrives at a window that opened after the word was drawn', () => {
    // The card is created and filled in the same handler, and the window is
    // not ready yet when pushCard runs. Without the replay on ready-to-show
    // the first word of every session would be blank.
    pushCard(session())
    const win = openOverlay(null) as unknown as FakeWindow
    win.emit('ready-to-show')

    expect(win.send).toHaveBeenCalled()
  })

  it('is forgotten when the session ends', () => {
    openOverlay(null)
    pushCard(session())
    closeOverlay()

    const win = openOverlay(null) as unknown as FakeWindow
    win.emit('ready-to-show')
    expect(win.send).not.toHaveBeenCalled()
  })
})

describe('moving to another screen', () => {
  it('lists the displays and says which one the stage is on', () => {
    const stage = fakeWindow({}) as unknown as Parameters<typeof listDisplays>[0]
    const displays = listDisplays(stage)

    expect(displays).toHaveLength(2)
    expect(displays.filter((display) => display.hasStage)).toHaveLength(1)
  })

  it('puts the card on the chosen display', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    moveOverlayToDisplay(2)

    // Bottom-right of display 2's work area, which starts at x=1920.
    expect(win.bounds.x).toBeGreaterThan(1920)
  })

  it('ignores a display that is not there', () => {
    const win = openOverlay(null) as unknown as FakeWindow
    const before = { ...win.bounds }
    moveOverlayToDisplay(99)
    expect(win.bounds).toEqual(before)
  })
})

describe('resizing from a corner', () => {
  /** Opens the card and puts it somewhere with room on every side. */
  function card(): FakeWindow {
    const win = openOverlay(null) as unknown as FakeWindow
    win.bounds = { x: 500, y: 400, width: 460, height: 300 }
    return win
  }

  it('grows down and right from the bottom-right, leaving the origin alone', () => {
    const win = card()
    beginOverlayResize('se')
    resizeOverlayBy(40, 30)

    expect(win.bounds).toEqual({ x: 500, y: 400, width: 500, height: 330 })
  })

  it('moves the origin when the corner pulled is the origin', () => {
    // Pulling the top-left makes the window bigger *and* moves it: the
    // bottom-right is the corner that must not shift.
    const win = card()
    beginOverlayResize('nw')
    resizeOverlayBy(-40, -30)

    expect(win.bounds).toEqual({ x: 460, y: 370, width: 500, height: 330 })
    // Started at x 500 + width 460; the bottom-right stays exactly there.
    expect(win.bounds.x + win.bounds.width).toBe(960)
    expect(win.bounds.y + win.bounds.height).toBe(700)
  })

  it('sizes one axis each way from the other two corners', () => {
    const win = card()
    beginOverlayResize('ne')
    resizeOverlayBy(40, -30)
    // Right edge moves out, top edge moves up, left and bottom stay.
    expect(win.bounds).toEqual({ x: 500, y: 370, width: 500, height: 330 })

    endOverlayResize()
    win.bounds = { x: 500, y: 400, width: 460, height: 300 }
    beginOverlayResize('sw')
    resizeOverlayBy(-40, 30)
    expect(win.bounds).toEqual({ x: 460, y: 400, width: 500, height: 330 })
  })

  it('measures from where the pointer went down, not per move', () => {
    // Applied as a delta each time, a pointer that outruns the window
    // leaves the two drifting apart over one gesture.
    const win = card()
    beginOverlayResize('se')
    resizeOverlayBy(10, 10)
    resizeOverlayBy(40, 30)

    expect(win.bounds).toEqual({ x: 500, y: 400, width: 500, height: 330 })
  })

  it('stops at the minimum without sliding the far edge', () => {
    // The bug this guards: clamp the width but take x from the pointer and
    // the window stops growing while it goes on moving, which is an
    // examiner dragging a card that will not do what they are asking.
    const win = card()
    beginOverlayResize('nw')
    resizeOverlayBy(9999, 9999)

    expect(win.bounds.width).toBe(360)
    expect(win.bounds.height).toBe(220)
    // Bottom-right is still where it started.
    expect(win.bounds.x + win.bounds.width).toBe(960)
    expect(win.bounds.y + win.bounds.height).toBe(700)
  })

  it('stops at the maximum', () => {
    const win = card()
    beginOverlayResize('se')
    resizeOverlayBy(9999, 9999)

    expect(win.bounds).toEqual({ x: 500, y: 400, width: 900, height: 720 })
  })

  it('does nothing once the gesture has ended', () => {
    const win = card()
    beginOverlayResize('se')
    endOverlayResize()
    const before = { ...win.bounds }
    resizeOverlayBy(100, 100)

    expect(win.bounds).toEqual(before)
  })
})

describe('what the stage is told', () => {
  it('reports protection as off when the platform cannot do it', () => {
    // EX-017 refuses to start a session here, so the stage should never show
    // this in a shipped build -- but it must not claim the card is hidden.
    supports.mockReturnValue(false)
    openOverlay(null)
    expect(overlayState().protected).toBe(false)
  })

  it('reports closed after the session ends', () => {
    openOverlay(null)
    closeOverlay()
    expect(overlayState().open).toBe(false)
  })
})
