import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The stage window.
 *
 * Electron is mocked, the same way overlay.test.ts mocks it: these assert the
 * decisions this module makes about the window, not what Windows does with
 * them afterwards.
 */

interface FakeWindow {
  options: Record<string, unknown>
  listeners: Map<string, (...args: unknown[]) => void>
}

const made: FakeWindow[] = []

function fakeWindow(options: Record<string, unknown>) {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  made.push({ options, listeners })
  return {
    options,
    listeners,
    show: vi.fn(),
    isDestroyed: () => false,
    loadURL: vi.fn(),
    loadFile: vi.fn(),
    once: (event: string, handler: (...args: unknown[]) => void) => listeners.set(event, handler),
    on: (event: string, handler: (...args: unknown[]) => void) => listeners.set(event, handler),
    webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() },
  }
}

const name = vi.fn(() => 'ExtraSchool Spell Bee Examiner')
const version = vi.fn(() => '0.1.12')

vi.mock('electron', () => ({
  // A `function`, not an arrow: `new` on an arrow function throws, and the
  // module under test constructs this.
  BrowserWindow: vi.fn(function (options: Record<string, unknown>) {
    return fakeWindow(options)
  }),
  app: {
    getName: () => name(),
    getVersion: () => version(),
  },
  shell: { openExternal: vi.fn() },
}))

const { createStageWindow } = await import('./windows')

beforeEach(() => {
  made.length = 0
  name.mockReturnValue('ExtraSchool Spell Bee Examiner')
  version.mockReturnValue('0.1.12')
})

describe('the stage window', () => {
  it('puts the version in the title', () => {
    createStageWindow()

    // The first question asked of an examiner on the phone. Every other
    // answer means walking them through the About box or Add or remove
    // programs while the app is in front of them.
    expect(made[0]?.options['title']).toBe('ExtraSchool Spell Bee Examiner 0.1.12')
  })

  it('says which build it is as well as which version', () => {
    // A staging install sits beside the production one on the same laptop,
    // and the two are told apart by this string and the taskbar entry.
    name.mockReturnValue('ExtraSchool Spell Bee Examiner (Staging)')
    version.mockReturnValue('0.1.12-staging.3')

    createStageWindow()

    expect(made[0]?.options['title']).toBe(
      'ExtraSchool Spell Bee Examiner (Staging) 0.1.12-staging.3',
    )
  })

  it('does not let the document take the title back', () => {
    // renderer/index.html has a <title>, and Electron hands the window
    // title to the page by default -- so without this the title above
    // lasts until the first paint. It went unnoticed for as long as the
    // two strings matched, which they no longer do.
    createStageWindow()

    const updated = made[0]?.listeners.get('page-title-updated')
    expect(updated).toBeTypeOf('function')

    const event = { preventDefault: vi.fn() }
    updated?.(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })
})
