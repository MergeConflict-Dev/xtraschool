// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import { DEFAULT_VOICE } from '../../shared/voice'
import { DEFAULT_RATE, useWordAudio } from './useWordAudio'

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
  /** The speed control writes these; a real element has them. */
  playbackRate = 1
  preservesPitch = false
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

function Probe({ voice }: { voice?: 'british' | 'indian' } = {}) {
  const audio = useWordAudio(voice)
  return (
    <div>
      <span data-testid="recording">{String(audio.usingRecording)}</span>
      <span data-testid="speaking">{String(audio.speaking)}</span>
      <span data-testid="fellBack">{String(audio.spokenBy?.fellBack === true)}</span>
      <button onClick={() => audio.play('w-1', { onStart: () => started.push('w-1') })}>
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
let blobTypes: string[]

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
  blobTypes = []
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn((blob: Blob) => {
      blobTypes.push(blob.type)
      return 'blob:fake-url'
    }),
    revokeObjectURL: revoke,
  })

  vi.mocked(examiner.getWordAudio).mockResolvedValue(null)
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

/** An MP3, as the portal used to send. */
/** An MP3, as the portal generates the Indian voice. */
const recording = () => ({
  bytes: new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
  hash: 'a'.repeat(64),
  voice: 'indian' as const,
})

/** A WAV, as Piper speaks the British voice locally. 'RIFF' then anything. */
const spokenWav = () => ({
  bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]),
  hash: 'b'.repeat(64),
  voice: 'british' as const,
})

describe('waking the output device', () => {
  // Windows powers an idle audio endpoint down and Chromium opens a stream
  // only on first play, so the start of the first word of a session gets
  // clipped -- worst on Bluetooth. The pre-flight's test word used to hide
  // this by accident until that checklist became a once-only screen.
  function stubAudioContext() {
    const started = vi.fn()
    const connect = vi.fn(function (this: unknown, to: unknown) {
      return to
    })
    const destination = { kind: 'destination' }
    const context = {
      state: 'running',
      sampleRate: 48000,
      resume: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
      destination,
      createBuffer: vi.fn(() => ({})),
      createBufferSource: vi.fn(() => ({ buffer: null, connect, start: started, onended: null })),
      createGain: vi.fn(() => ({ gain: { value: 1 }, connect })),
    }
    // A plain function, not an arrow: the code calls `new AudioContext()`,
    // and an arrow function has no [[Construct]], so a stub written that way
    // throws rather than warming anything.
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return context
      }),
    )
    return { context, started }
  }

  it('plays a moment of near-silence when the stage opens', async () => {
    const { context, started } = stubAudioContext()
    render(<Probe />)
    await act(async () => {})

    expect(started).toHaveBeenCalled()
    // Near-silent, not silent: some drivers treat a wholly silent stream as
    // idle and never wake, which would make the whole thing pointless.
    const gain = context.createGain.mock.results[0]!.value as { gain: { value: number } }
    expect(gain.gain.value).toBeGreaterThan(0)
    expect(gain.gain.value).toBeLessThan(0.01)
  })

  it('resumes a context an autoplay policy left suspended', async () => {
    const { context } = stubAudioContext()
    context.state = 'suspended'
    render(<Probe />)
    await act(async () => {})

    // A suspended context opens no device at all, so skipping this would
    // make the warm-up a no-op exactly where it is needed.
    expect(context.resume).toHaveBeenCalled()
  })

  it('carries on when the browser has no audio context', () => {
    vi.stubGlobal('AudioContext', undefined)
    expect(() => render(<Probe />)).not.toThrow()
  })
})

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

    it('declares a locally spoken word as wav, not mpeg', async () => {
      // Regression. The type was hardcoded to audio/mpeg from when every
      // recording came from the portal. Piper speaks WAV, and a blob
      // declaring RIFF bytes as MPEG does not decode: the element errors,
      // the system voice takes over, and the screen still says it is
      // playing the saved recording. Silent, and wrong in the one place
      // nobody doubts.
      vi.mocked(examiner.getWordAudio).mockResolvedValue(spokenWav())
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(blobTypes).toEqual(['audio/wav'])
    })

    it('still declares a portal mp3 as mpeg', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(blobTypes).toEqual(['audio/mpeg'])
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
      // DEFAULT_VOICE, not a literal: which word is fetched early is
      // what this test is about, and pinning the voice here made it
      // fail when the default changed, for a reason it does not cover.
      expect(examiner.getWordAudio).toHaveBeenCalledWith('w-2', DEFAULT_VOICE)
    })

    it('stays silent when the file will not decode', async () => {
      // There is no second voice. A word that will not play is silence and
      // a logged reason -- the fallback is what hid the first bug, where a
      // failed recording was read by Microsoft David while the screen said
      // it was playing the recording.
      const user = userEvent.setup()
      render(<Probe />)
      await act(async () => {})
      // The element exists after mount; make its next play reject.
      audioInstances.forEach((a) => (a.failPlay = true))

      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(spoken).toEqual([])
      expect(screen.getByTestId('recording').textContent).toBe('false')
    })

    it('plays at the chosen speed, with the pitch left alone', async () => {
      // Time-stretched, not pitch-shifted: slower has to be the same voice,
      // or it is a different person saying the word.
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(audioInstances[0]!.preservesPitch).toBe(true)
      expect(audioInstances[0]!.playbackRate).toBe(DEFAULT_RATE)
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
    it('stays silent rather than reading it in another voice', async () => {
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})

      expect(spoken).toEqual([])
      expect(played).toEqual([])
      expect(screen.getByTestId('recording').textContent).toBe('false')
    })

    it('does not count a play that made no sound', async () => {
      // The engine's rule that an unheard word was never asked. With no
      // audio there is nothing to hear, so nothing to count.
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(started).toEqual([])
    })

    it('stays silent when main throws', async () => {
      vi.mocked(examiner.getWordAudio).mockRejectedValue(new Error('gone'))
      const user = userEvent.setup()
      render(<Probe />)
      await user.click(screen.getByText('play'))
      await act(async () => {})
      expect(spoken).toEqual([])
    })
  })
})

describe('two voices', () => {
  /**
   * The examiner switches between a British voice (Piper, on this machine)
   * and an Indian one (generated by the portal, downloaded) from the stage,
   * mid-session. Two things have to hold for that to mean anything.
   */

  it('asks main for the voice it was given', async () => {
    const user = userEvent.setup()
    render(<Probe voice="indian" />)

    await user.click(screen.getByText('play'))

    await waitFor(() =>
      expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalledWith('w-1', 'indian'),
    )
  })

  it('does not serve the other voice from its own cache', async () => {
    // The fault this prevents: the cache was keyed on the word id alone, so
    // switching voice and replaying the word already on screen played the
    // blob fetched in the old one. The toggle appeared to do nothing until
    // the next word -- which is exactly the case it exists for, a child who
    // did not catch it.
    const user = userEvent.setup()
    const { rerender } = render(<Probe voice="british" />)
    await user.click(screen.getByText('play'))
    await waitFor(() => expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalled())

    vi.mocked(examiner.getWordAudio).mockClear()
    rerender(<Probe voice="indian" />)
    await user.click(screen.getByText('play'))

    await waitFor(() =>
      expect(vi.mocked(examiner.getWordAudio)).toHaveBeenCalledWith('w-1', 'indian'),
    )
  })

  it('reports which voice actually spoke, when it is not the one asked', async () => {
    vi.mocked(examiner.getWordAudio).mockResolvedValue({
      ...spokenWav(),
      fellBack: true,
    })
    const user = userEvent.setup()
    render(<Probe voice="indian" />)

    await user.click(screen.getByText('play'))
    await waitFor(() => expect(screen.getByTestId('fellBack')).toHaveTextContent('true'))
  })
})

describe('unmounting while a word is still loading', () => {
  /**
   * Found in use on 2026-11-23, and only on a word's first synthesis.
   *
   * The cache used to hold blob URLs, and the hook's cleanup revoked every
   * one of them. Anything still fetching then resolved into a URL that had
   * been taken away: the element answered "no supported source" and the
   * word was silent, while the file on disk was perfectly good.
   *
   * StrictMode made it routine in development by mounting, cleaning up and
   * mounting again, so any fetch slower than that window lost its URL --
   * which is exactly a first synthesis, and never a word already cached.
   * It is not only a development problem: ending a session while a word
   * loads does the same.
   */

  it('still plays a word whose fetch outlived a remount', async () => {
    let release: ((value: unknown) => void) | undefined
    const slow = new Promise((resolve) => {
      release = resolve
    })
    vi.mocked(examiner.getWordAudio).mockImplementation(async () => {
      await slow
      return spokenWav()
    })

    const user = userEvent.setup()
    const { unmount } = render(<Probe />)
    await user.click(screen.getByText('play'))

    // The cleanup runs while main is still working, exactly as StrictMode
    // does on every mount in development.
    unmount()
    render(<Probe />)
    release?.(null)

    await user.click(screen.getByText('play'))
    await waitFor(() => expect(screen.getByTestId('recording')).toHaveTextContent('true'))
  })

  it('lets go of the url when the hook goes away', async () => {
    // The reason the old code revoked at all, and the reason moving the
    // revoke could not simply drop it: two hundred words should not leave
    // two hundred blobs alive in the document.
    // The file's beforeEach leaves getWordAudio answering null, which is
    // "no audio for this word" -- not what this test is about.
    vi.mocked(examiner.getWordAudio).mockResolvedValue(spokenWav())

    const user = userEvent.setup()
    const { unmount } = render(<Probe />)

    await user.click(screen.getByText('play'))
    await waitFor(() => expect(screen.getByTestId('recording')).toHaveTextContent('true'))

    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:fake-url')
  })
})

describe('an empty clip', () => {
  it('is refused rather than cached, so a retry can still work', async () => {
    // Caching nothing is worse than having nothing: the entry sticks, and
    // every later play of that word serves the same silence. Switching
    // voice looked like a fix only because it uses a different key.
    vi.mocked(examiner.getWordAudio).mockResolvedValueOnce({
      bytes: new Uint8Array(0),
      hash: 'empty',
      voice: 'british' as const,
    })
    const user = userEvent.setup()
    render(<Probe />)

    await user.click(screen.getByText('play'))
    await waitFor(() => expect(screen.getByTestId('recording')).toHaveTextContent('false'))

    // The next attempt asks main again rather than serving the nothing.
    vi.mocked(examiner.getWordAudio).mockResolvedValue(spokenWav())
    await user.click(screen.getByText('play'))
    await waitFor(() => expect(screen.getByTestId('recording')).toHaveTextContent('true'))
  })
})
