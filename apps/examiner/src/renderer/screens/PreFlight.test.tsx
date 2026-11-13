// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { AppInfo, ExaminerApi } from '../../shared/ipc'
import { PreFlight } from './PreFlight'

/**
 * Before you share your screen (EX-017).
 *
 * The test that matters most is the refusal. Below Windows 10 build 19041
 * `setContentProtection` degrades silently -- the examiner card becomes a
 * black rectangle over the stage, which the examiner cannot see and the
 * students can -- and a session that starts wrong cannot be un-shown to the
 * children watching. So there must be no way past this screen on such a
 * machine, and the tests say so from both directions.
 */

class FakeUtterance {
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  lang = ''
  rate = 1
  voice: unknown = null
  constructor(readonly text: string) {}
}

let spoken: FakeUtterance[]
/** Blob urls the pre-flight actually played. */
let played: string[]

/** The test word goes through Piper like any other, so it plays through an
 *  `<audio>` element rather than the synthesiser. */
class FakeAudio {
  src = ''
  preload = ''
  currentTime = 0
  playbackRate = 1
  preservesPitch = false
  onplaying: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null

  play = () => {
    played.push(this.src)
    this.onplaying?.()
    return Promise.resolve()
  }
  pause = () => {}
}

const examiner = { getWordAudio: vi.fn(), sayPhrase: vi.fn() } as unknown as ExaminerApi

function info(overrides: Partial<AppInfo> = {}): AppInfo {
  return {
    name: 'ExtraSchool Spell Bee Examiner',
    version: '0.0.0',
    electron: '45.2.2',
    chrome: '156',
    platform: 'win32',
    release: '10.0.26200',
    build: 26200,
    supportsContentProtection: true,
    ...overrides,
  }
}

beforeEach(() => {
  vi.unstubAllGlobals()
  spoken = []
  played = []
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:word', revokeObjectURL: vi.fn() })
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [],
    speak: (utterance: FakeUtterance) => {
      spoken.push(utterance)
      utterance.onstart?.()
    },
    cancel: () => {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
  // The sound check ticks on `onplaying`, not on the click: a button that
  // ticks itself when nothing came out is the check failing silently. The
  // stub therefore has to say that sound began, which the old one never
  // did -- it only mattered once the word started coming from Piper
  // through an <audio> element rather than from the synthesiser.
  vi.stubGlobal('Audio', FakeAudio)

  // The test word goes through `sayPhrase`, not `getWordAudio`. That
  // distinction is the whole bug this double now pins down: the pre-flight
  // used to ask for a word with the id 'preflight-test', and because this
  // mock answered anything it was asked, the check passed here and could
  // never tick on a real machine.
  vi.mocked(examiner.sayPhrase).mockResolvedValue({
    bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    hash: 'a'.repeat(64),
  })
  // Deliberately honest: there is no word on any machine with that id, so
  // anything that goes back to asking for one fails here too.
  vi.mocked(examiner.getWordAudio).mockResolvedValue(null)
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

function mount(appInfo: AppInfo | null = info()) {
  const onStart = vi.fn()
  const onBack = vi.fn()
  render(<PreFlight info={appInfo} onStart={onStart} onBack={onBack} />)
  return { onStart, onBack }
}

describe('PreFlight', () => {
  describe('on a machine that cannot hide the card', () => {
    const tooOld = info({ supportsContentProtection: false, build: 18363, release: '10.0.18363' })

    it('refuses, and says so in plain words', () => {
      mount(tooOld)
      expect(screen.getByText(/can't hide the examiner card/)).toBeInTheDocument()
      expect(screen.getByText(/black box to everyone watching/)).toBeInTheDocument()
    })

    it('offers no way to start', () => {
      // This one refuses rather than warns. A session that starts wrong
      // cannot be un-shown to the children watching.
      mount(tooOld)
      expect(screen.queryByRole('button', { name: /start/i })).not.toBeInTheDocument()
    })

    it('says what the examiner can actually do', () => {
      mount(tooOld)
      expect(screen.getByText(/different computer, or update Windows/)).toBeInTheDocument()
    })

    it('names the version it found', () => {
      // So an organiser on the phone can tell which machine this is.
      mount(tooOld)
      expect(screen.getByText(/10\.0\.18363/)).toBeInTheDocument()
      expect(screen.getByText(/18363/)).toBeInTheDocument()
    })

    it('still lets them go back', () => {
      mount(tooOld)
      expect(screen.getByRole('button', { name: '← Back' })).toBeInTheDocument()
    })
  })

  describe('on a machine that can', () => {
    it('shows the three checks', () => {
      mount()
      expect(screen.getByText('Sound')).toBeInTheDocument()
      expect(screen.getByText('Share system audio')).toBeInTheDocument()
      expect(screen.getByText('The examiner card')).toBeInTheDocument()
    })

    it('counts the ticks', async () => {
      const user = userEvent.setup()
      mount()
      expect(screen.getByText(/0 of 3 checked/)).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Done that' }))
      expect(screen.getByText(/1 of 3 checked/)).toBeInTheDocument()
    })

    it('ticks sound when a word is actually heard', async () => {
      // On the play starting, not on the click: a button that ticks itself
      // when nothing came out is the check failing silently.
      const user = userEvent.setup()
      mount()
      await user.click(screen.getByRole('button', { name: 'Play a test word' }))

      // The tick is awaited first: playing now goes through an async fetch
      // from main, so asserting immediately after the click races it.
      expect(await screen.findByText(/1 of 3 checked/)).toBeInTheDocument()
      // The renderer plays bytes now, not text, so that it played at all is
      // what the sound check can observe.
      expect(played).toHaveLength(1)
    })

    it('never blocks the start', async () => {
      // An examiner who runs four of these a week does not need to tick
      // boxes about a laptop they know.
      const user = userEvent.setup()
      const { onStart } = mount()

      const start = screen.getByRole('button', { name: 'Start the session' })
      expect(start).toBeEnabled()
      await user.click(start)
      expect(onStart).toHaveBeenCalledOnce()
    })

    it('changes the start button once everything is ticked', async () => {
      const user = userEvent.setup()
      mount()
      await user.click(screen.getByRole('button', { name: 'Play a test word' }))
      await user.click(screen.getByRole('button', { name: 'Done that' }))
      await user.click(screen.getByRole('button', { name: 'Understood' }))

      expect(
        await screen.findByRole('button', { name: 'Everything checks out — start' }),
      ).toBeInTheDocument()
    })

    it('tells the examiner how to share sound on both platforms', () => {
      mount()
      expect(screen.getByText('Zoom')).toBeInTheDocument()
      expect(screen.getByText('Teams')).toBeInTheDocument()
      expect(screen.getByText(/Share sound/)).toBeInTheDocument()
      expect(screen.getByText(/Include computer sound/)).toBeInTheDocument()
    })

    it('is honest that the examiner card does not exist yet', () => {
      // EX-010 is blocked on the EX-019 spike. Claiming otherwise on the
      // screen that exists to prevent a leak would be the worst possible
      // place to be optimistic.
      mount()
      expect(screen.getByText(/Not built yet/)).toBeInTheDocument()
      expect(screen.getByText(/working by\s+ear/)).toBeInTheDocument()
    })

    it('points at the Windows control for the output device', () => {
      // DESIGN.md asks for a device picker; enumerateDevices only labels
      // devices after microphone permission, which security.ts denies.
      mount()
      expect(screen.getByText(/speaker icon in the Windows taskbar/)).toBeInTheDocument()
    })

    it('goes back to setup', async () => {
      const user = userEvent.setup()
      const { onBack } = mount()
      await user.click(screen.getByRole('button', { name: '← Back' }))
      expect(onBack).toHaveBeenCalledOnce()
    })
  })

  describe('before the app info has arrived', () => {
    it('draws the checks rather than a blank screen', () => {
      // One IPC hop. Blocking on it would be a flash of nothing between
      // setup and the stage.
      mount(null)
      expect(screen.getByText('Sound')).toBeInTheDocument()
    })
  })
})
