import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Speaking the word, through the browser's own speech synthesis.
 *
 * This is EX-011's *fallback* path arriving early. EX-011 plays a cached MP3
 * generated once by Cloud TTS, so that every student in the country hears the
 * same voice saying the word the same way -- which a synthesiser reading from
 * whatever voices happen to be installed on the examiner's laptop cannot
 * promise. It needs EX-004 to download those files, and EX-004 needs PT-042.
 * Until then this is what makes a word audible at all.
 *
 * Rate 0.82, from the prototype. A word being spelled has to be slower than
 * speech normally is; at 1.0 a child asks for a replay every time.
 */

const RATE = 0.82
const LANG = 'en-GB'

export interface Speech {
  supported: boolean
  voices: SpeechSynthesisVoice[]
  /**
   * Whether any installed voice is actually British.
   *
   * Windows ships US voices only -- on the machine this was written on,
   * Electron offers three and every one of them is en-US. en-GB needs a
   * language pack the examiner has no reason to have installed. Setting
   * `lang` does not help: the chosen voice is what speaks. So the stage says
   * which accent the student is hearing rather than letting an examiner
   * assume it is the one DESIGN.md asks for, and EX-011's cached recordings
   * are what finally make it the same voice for every student anywhere.
   */
  britishAvailable: boolean
  voiceName: string | null
  setVoiceName: (name: string) => void
  speaking: boolean
  /** `onStart` fires when audio actually begins, not when it is requested. */
  speak: (text: string, handlers?: { onStart?: () => void }) => void
  cancel: () => void
}

function isBritish(voice: SpeechSynthesisVoice): boolean {
  return /en[-_]GB/i.test(voice.lang)
}

function preferred(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  return voices.find(isBritish) ?? voices.find((voice) => /^en/i.test(voice.lang))
}

export function useSpeech(): Speech {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voiceName, setVoiceName] = useState<string | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const voicesRef = useRef<SpeechSynthesisVoice[]>([])

  useEffect(() => {
    if (!supported) {
      console.warn('[stage] this build has no speech synthesis; words cannot be played')
      return
    }

    const read = () => {
      // Chromium populates this asynchronously, so the first call is usually
      // empty and `voiceschanged` is what actually has the list.
      const available = window.speechSynthesis.getVoices()
      voicesRef.current = available
      setVoices(available)
      setVoiceName((current) => current ?? preferred(available)?.name ?? null)
      if (available.length === 0) {
        console.warn('[stage] no speech voices are installed; the word may not be audible')
      }
    }

    read()
    window.speechSynthesis.addEventListener('voiceschanged', read)
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', read)
      window.speechSynthesis.cancel()
    }
  }, [supported])

  const cancel = useCallback(() => {
    if (!supported) return
    window.speechSynthesis.cancel()
    setSpeaking(false)
  }, [supported])

  const speak = useCallback<Speech['speak']>(
    (text, handlers) => {
      if (!supported) return

      // Chromium queues utterances. Without this, pressing replay three times
      // says the word three times in a row rather than restarting it.
      window.speechSynthesis.cancel()

      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = LANG
      utterance.rate = RATE
      const chosen = voicesRef.current.find((voice) => voice.name === voiceName)
      if (chosen) utterance.voice = chosen

      utterance.onstart = () => {
        setSpeaking(true)
        // Counted here rather than on request: a play that never produced
        // sound is not a play, and the whole asked/not-asked rule in the
        // engine rests on this being honest.
        handlers?.onStart?.()
      }
      const done = () => {
        setSpeaking(false)
      }
      utterance.onend = done
      utterance.onerror = (event) => {
        // 'interrupted' and 'canceled' are us calling cancel(), not faults.
        if (event.error !== 'interrupted' && event.error !== 'canceled') {
          console.warn(`[stage] speech failed: ${event.error}`)
        }
        done()
      }

      window.speechSynthesis.speak(utterance)
    },
    [supported, voiceName],
  )

  return {
    supported,
    voices,
    britishAvailable: voices.some(isBritish),
    voiceName,
    setVoiceName,
    speaking,
    speak,
    cancel,
  }
}
