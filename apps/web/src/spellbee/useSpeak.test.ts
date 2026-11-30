import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RECORDING, useSpeaker } from './useSpeak'

/**
 * Which voice an organiser actually hears.
 *
 * jsdom implements neither `HTMLMediaElement.play` nor `speechSynthesis`,
 * so both are stubbed here -- which is the point: these tests are about
 * which of the two is asked to speak, not about either one working.
 */

class FakeAudio {
  static last: FakeAudio | null = null

  src = ''
  onplaying: (() => void) | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  paused = false
  /** Set when play() should reject, as it does for a file that will not decode. */
  failing = false

  constructor() {
    FakeAudio.last = this
  }

  play(): Promise<void> {
    if (this.failing) return Promise.reject(new Error('cannot decode'))
    this.onplaying?.()
    return Promise.resolve()
  }

  pause(): void {
    this.paused = true
  }

  /** What the browser does when the file runs out. */
  finish(): void {
    this.onended?.()
  }
}

const spoken: string[] = []
/** Which SpeechSynthesisVoice each utterance was given, in order. */
const spokenBy: (string | null)[] = []
const VOICES = [
  { name: 'Microsoft Ravi', lang: 'en-IN' },
  { name: 'Google UK English Female', lang: 'en-GB' },
]

beforeEach(() => {
  spoken.length = 0
  spokenBy.length = 0
  FakeAudio.last = null
  vi.stubGlobal('Audio', FakeAudio)
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      onstart: (() => void) | null = null
      onend: (() => void) | null = null
      onerror: (() => void) | null = null
      rate = 1
      lang = ''
      voice: unknown = null
      constructor(public text: string) {}
    },
  )
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => VOICES,
    addEventListener: () => {},
    removeEventListener: () => {},
    cancel: () => {},
    speak: (utterance: {
      text: string
      voice?: { name: string } | null
      onstart?: (() => void) | null
    }) => {
      spoken.push(utterance.text)
      spokenBy.push(utterance.voice?.name ?? null)
      utterance.onstart?.()
    },
  })
})

afterEach(() => {
  // Unmounted before the stubs go. The hook cancels whatever is sounding on
  // the way out, and testing-library's own cleanup runs after this hook --
  // so without the explicit call it reaches a `window.speechSynthesis` that
  // `unstubAllGlobals` has already taken away.
  cleanup()
  vi.unstubAllGlobals()
})

describe('playing a word', () => {
  it('plays the recording where the API gave one', () => {
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.speak('w1', { text: 'atlas', src: 'https://words/atlas.mp3' })
    })

    expect(FakeAudio.last?.src).toBe('https://words/atlas.mp3')
    // The whole point: the browser voice is not what sounded.
    expect(spoken).toEqual([])
    expect(result.current.speakingId).toBe('w1')
  })

  it('synthesises when the word has no recording', () => {
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.speak('w1', { text: 'atlas. a book of maps', src: null })
    })

    expect(FakeAudio.last).toBeNull()
    expect(spoken).toEqual(['atlas. a book of maps'])
  })

  it('reads the meaning after the recording, which never contains one', () => {
    // A recording is `word.word` synthesised and nothing else, so without
    // this "Read meaning too" does nothing at all on a recorded word.
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.speak('w1', {
        text: 'atlas. a book of maps',
        src: 'https://words/atlas.mp3',
        tail: 'a book of maps',
      })
    })
    expect(spoken).toEqual([])

    act(() => {
      FakeAudio.last?.finish()
    })

    expect(spoken).toEqual(['a book of maps'])
    // Still this row's button showing stop, across both halves.
    expect(result.current.speakingId).toBe('w1')
  })

  it('stops when the recording ends and nothing follows it', () => {
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.speak('w1', { text: 'atlas', src: 'https://words/atlas.mp3', tail: null })
    })
    act(() => {
      FakeAudio.last?.finish()
    })

    expect(spoken).toEqual([])
    expect(result.current.speakingId).toBeNull()
  })

  it('falls back to the browser voice when the recording will not play', async () => {
    const { result } = renderHook(() => useSpeaker())

    await act(async () => {
      result.current.speak('w1', { text: 'atlas. a book of maps', src: 'https://words/gone.mp3' })
      const audio = FakeAudio.last!
      audio.failing = true
      await audio.play().catch(() => {
        audio.onerror?.()
      })
    })

    // The full text, not the word alone: a silent recording must not also
    // cost the organiser the meaning they asked to hear.
    expect(spoken).toEqual(['atlas. a book of maps'])
  })
})

describe('choosing the voice', () => {
  it('plays the recording by default', () => {
    const { result } = renderHook(() => useSpeaker())
    expect(result.current.voiceName).toBe(RECORDING)
  })

  it('synthesises a recorded word when a named voice is chosen', () => {
    // The only way to hear a recorded word read any other way, and the
    // reason this control exists: an organiser who suspects a recording is
    // wrong can hear the same word read by the browser and compare.
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.setVoiceName('Microsoft Ravi')
    })
    act(() => {
      result.current.speak('w1', { text: 'atlas', src: 'https://words/atlas.mp3' })
    })

    expect(FakeAudio.last).toBeNull()
    expect(spoken).toEqual(['atlas'])
    expect(spokenBy).toEqual(['Microsoft Ravi'])
  })

  it('still prefers an en-GB voice for a word the recording cannot cover', () => {
    // Choosing the recording must not throw away the best available accent
    // for the words that fall through to the synthesiser anyway.
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.speak('w1', { text: 'atlas', src: null })
    })

    expect(spokenBy).toEqual(['Google UK English Female'])
  })

  it('goes back to the recording when it is chosen again', () => {
    const { result } = renderHook(() => useSpeaker())

    act(() => {
      result.current.setVoiceName('Microsoft Ravi')
    })
    act(() => {
      result.current.setVoiceName(RECORDING)
    })
    act(() => {
      result.current.speak('w1', { text: 'atlas', src: 'https://words/atlas.mp3' })
    })

    expect(FakeAudio.last?.src).toBe('https://words/atlas.mp3')
    expect(spoken).toEqual([])
  })
})
