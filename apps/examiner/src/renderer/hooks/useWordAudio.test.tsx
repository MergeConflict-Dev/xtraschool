// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import { useWordAudio } from './useWordAudio'

/**
 * Playing a word (EX-011).
 *
 * The recording first and the synthesiser only when there is not one --
 * that order is the whole feature, because every student in the country has
 * to hear the same voice saying the word the same way.
 *
 * The fallback is what gets tested hardest. It is the path that runs on a
 * machine that has not finished syncing, which is every machine on the
 * morning of its first contest.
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
let played: string[]
let audioInstances: FakeAudio[]

class FakeAudio {
  src = ''
  preload = ''
  currentTime = 0
  onplaying: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  /** Set by a test to make play() reject, as a bad codec would. */
  failPlay = false

  constructor() {
    audioInstances.push(this)
  }

  // Arrow properties rather than methods: the hook stores the element and
  // calls these off it, and eslint is right that a detached method would
  // lose `this`.
  play = (): Promise<void> => {
    if (this.failPlay) return Promise.reject(new Error('decode failed'))
    played.push(this.src)
    this.onplaying?.()
    return Promise.resolve()
  }

  pause = (): void => {}
}

const examiner = { getWordAudio: vi.fn() } as unknown as ExaminerApi

function Probe() {
  const audio = useWordAudio()
  return (
    <div>
      <span data-testid="recording">{String(audio.usingRecording)}</span>
      <span data-testid="speaking">{String(audio.speaking)}</span>
      <button onClick={() => audio.play('w-1', 'atlas', { onStart: () => started.push('w-1') })}>
        play
      </button>
      <button onClick={() => audio.preload('w-2')}>preload</button>
      <button onClick={() => audio.cancel()}>cancel</button>
    </div>
  )
}

let started: string[]
/** Held as a variable rather than read off the stubbed URL object:
 *  eslint reads `URL.revokeObjectURL` as an unbound method, and it is
 *  right that detaching one is usually a mistake. */
let revoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.unstubAllGlobals()
  spoken = []
  played = []
  audioInstances = []
  started = []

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
  vi.stubGlobal('Audio', FakeAudio)
  revoke = vi.fn()
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:fake-url'),
    revokeObjectURL: revoke,
  })

  vi.mocked(examiner.getWordAudio).mockResolvedValue(null)
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

const recording = () => ({ bytes: new Uint8Array([1, 2, 3]), hash: 'a'.repeat(64) })

describe('useWordAudio', () => {
  describe('with a recording', () => {
    beforeEach(() => {
      vi.mocked(examiner.getWordAudio).mockResolvedValue(recording())
    })

    it('plays the file rather than the synthesiser', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(played).toEqual(['blob:fake-url'])
      expect(spoken).toEqual([])
    })

    it('says it is using a recording', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(screen.getByTestId('recording').textContent).toBe('true')
    })

    it('counts the play when the sound actually starts', async () => {
      // Not when it is requested: the engine's rule that an unheard word was
      // never asked is only honest if this is.
      const user = userEvent.setup()
      render(<Probe />)
      expect(started).toEqual([])

      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(started).toEqual(['w-1'])
    })

    it('fetches a word once, however often it is played', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(examiner.getWordAudio).toHaveBeenCalledTimes(1)
      expect(played).toHaveLength(2)
    })

    it('preloads a word before it is needed', async () => {
      // A child takes fifteen seconds to spell a word and the fetch takes
      // milliseconds; the one time an examiner would wait is the one time
      // it matters.
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('preload'))
      await act(async () => {})
      expect(examiner.getWordAudio).toHaveBeenCalledWith('w-2')
    })

    it('falls back when the file will not decode', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await act(async () => {})
      // The element exists after mount; make its next play reject.
      audioInstances.forEach((a) => (a.failPlay = true))

      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(spoken.map((u) => u.text)).toEqual(['atlas'])
      expect(screen.getByTestId('recording').textContent).toBe('false')
    })

    it('reuses one audio element rather than leaking a decoder per word', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(audioInstances).toHaveLength(1)
    })

    it('revokes its blob urls when it goes away', async () => {
      // Blob URLs are held by the document until revoked; a session of two
      // hundred words would otherwise keep two hundred of them.
      const user = userEvent.setup()
      const { unmount } = render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      unmount()
      expect(revoke).toHaveBeenCalledWith('blob:fake-url')
    })
  })

  describe('without a recording', () => {
    it('uses the synthesiser', async () => {
      // The path every machine takes on the morning of its first contest.
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(spoken.map((u) => u.text)).toEqual(['atlas'])
      expect(played).toEqual([])
      expect(screen.getByTestId('recording').textContent).toBe('false')
    })

    it('still counts the play when the voice starts', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(started).toEqual(['w-1'])
    })

    it('uses the synthesiser when main throws', async () => {
      vi.mocked(examiner.getWordAudio).mockRejectedValue(new Error('gone'))
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(spoken.map((u) => u.text)).toEqual(['atlas'])
    })
  })
})
