import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Saying a word out loud, for an organiser checking the list.
 *
 * Two paths: the recording the portal generated (`audio_url`), and the
 * browser's own speech synthesis where there is none. The recording is the
 * Indian voice the examiner app plays, so an organiser checking a word
 * hears what a child will hear rather than an approximation of it.
 *
 * The synthesiser is still the fallback and always will be. A word whose
 * recording has not been generated yet, an environment with no words
 * bucket, a file that will not decode -- all three are ordinary, and none
 * of them is a reason for the button to do nothing.
 *
 * This is NOT the examiner's `useSpeech`. That one runs a contest and cares
 * which accent a child hears; this one is an organiser pressing play to
 * check a spelling, so it is deliberately smaller. If a third caller ever
 * wants one, that is the moment to extract a shared hook rather than now.
 *
 * Rate 0.82 and en-GB, matching the examiner: a word being spelled has to
 * be slower than speech normally is.
 */

const RATE = 0.82
const LANG = 'en-GB'

/**
 * What `voiceName` holds when a word should play from its own recording.
 *
 * A sentinel in the same field as the browser voices rather than a second
 * flag beside it, because the two are one choice: a word is read by the
 * recording or by a named voice, never by both. Two pieces of state would
 * allow a fourth combination that means nothing.
 *
 * The colon is what keeps it from colliding with a real voice: browsers
 * name theirs 'Google UK English Female', 'Microsoft Ravi - English
 * (India)' and so on, and none of them is punctuated like a URL scheme.
 */
export const RECORDING = 'recording:indian'

export interface Speaker {
  /** Whether this browser can synthesise at all. Recordings play regardless. */
  supported: boolean
  voices: SpeechSynthesisVoice[]
  /** A voice's name, or RECORDING. Never null: something always speaks. */
  voiceName: string
  setVoiceName: (name: string) => void
  /** Which word is sounding, so the row can show it. */
  speakingId: string | null
  speak: (id: string, say: Utterance) => void
  cancel: () => void
}

/** One press of play, and everything the hook needs to honour it. */
export interface Utterance {
  /** Everything to say, for when it is the synthesiser saying it. */
  text: string
  /** The word's recording, where the API gave us one. */
  src?: string | null
  /**
   * Said after the recording finishes.
   *
   * A recording is the word and only ever the word -- `word_audio.py`
   * synthesises `word.word` and nothing else -- so "Read meaning too" has
   * nothing to read unless the meaning follows separately. Without this the
   * checkbox silently stopped working for every recorded word the moment
   * recordings started arriving.
   */
  tail?: string | null
}

function isEnglish(voice: SpeechSynthesisVoice): boolean {
  return /^en/i.test(voice.lang)
}

export function useSpeaker(): Speaker {
  // The object, not the key. `'speechSynthesis' in window` is true when
  // something has defined the property and left it undefined, and then
  // every call through it throws -- which is how this screen first failed
  // to render at all rather than falling back quietly.
  const supported =
    typeof window !== 'undefined' && typeof window.speechSynthesis?.getVoices === 'function'
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  // The recording by default. It is the voice a child will actually hear,
  // so it is the one an organiser checking the list should hear first.
  const [voiceName, setVoiceName] = useState<string>(RECORDING)
  // Which browser voice speaks when the recording is chosen and the word
  // has none. Kept apart from `voiceName` so that choosing the recording
  // does not throw away the best available accent for the words that fall
  // through to the synthesiser anyway.
  const [fallbackVoice, setFallbackVoice] = useState<string | null>(null)
  const [speakingId, setSpeakingId] = useState<string | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    if (!supported) return

    // getVoices() is empty on first call in Chrome and fills in
    // asynchronously, so both the immediate read and the event are needed:
    // the event never fires if the list was already populated.
    const load = () => {
      const all = window.speechSynthesis.getVoices().filter(isEnglish)
      setVoices(all)
      setFallbackVoice(
        (current) =>
          current ?? all.find((v) => /en[-_]GB/i.test(v.lang))?.name ?? all[0]?.name ?? null,
      )
    }

    load()
    window.speechSynthesis.addEventListener('voiceschanged', load)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load)
  }, [supported])

  const cancel = useCallback(() => {
    if (supported) window.speechSynthesis.cancel()
    audio.current?.pause()
    setSpeakingId(null)
  }, [supported])

  // Leaving the screen mid-word otherwise keeps talking: speechSynthesis is
  // a property of the window, not of this component.
  useEffect(() => cancel, [cancel])

  /** The synthesiser. Also the fallback when a recording will not play. */
  const speakAloud = useCallback(
    (id: string, text: string) => {
      if (!supported) return

      const utterance = new SpeechSynthesisUtterance(text)
      utterance.rate = RATE
      utterance.lang = LANG
      // On RECORDING this is a word with no recording of its own, so it
      // falls through to whichever voice the browser was going to use.
      const wanted = voiceName === RECORDING ? fallbackVoice : voiceName
      const voice = voices.find((v) => v.name === wanted)
      if (voice) utterance.voice = voice

      utterance.onstart = () => setSpeakingId(id)
      utterance.onend = () => setSpeakingId((current) => (current === id ? null : current))
      utterance.onerror = () => setSpeakingId((current) => (current === id ? null : current))

      window.speechSynthesis.speak(utterance)
    },
    [supported, voices, voiceName, fallbackVoice],
  )

  const speak = useCallback(
    (id: string, { text, src, tail }: Utterance) => {
      // Always stop whatever is sounding first. Two utterances queue rather
      // than replace, so pressing play down a list would read every word
      // you had passed on the way.
      if (supported) window.speechSynthesis.cancel()
      audio.current?.pause()

      // A named voice is an instruction to synthesise, and it is the only
      // way to hear a recorded word read any other way -- which is how you
      // compare the two, or check a recording you suspect is wrong.
      if (!src || voiceName !== RECORDING) {
        speakAloud(id, text)
        return
      }

      // One reused element rather than one per row: a page of twenty
      // <audio> tags is twenty media decoders for a button most people
      // never press.
      //
      // Plain `src`, deliberately no crossOrigin: the words bucket sends no
      // CORS headers, and an element that asks for them is an element the
      // browser refuses to play. Nothing here reads the bytes, so none are
      // needed.
      const element = (audio.current ??= new Audio())
      element.src = src
      element.onplaying = () => setSpeakingId(id)
      element.onended = () => {
        // The meaning, where the organiser asked for it. speakAloud keeps
        // `speakingId` on this row until it finishes, so the button stays
        // showing stop across both halves rather than flickering between.
        if (tail) speakAloud(id, tail)
        else setSpeakingId((current) => (current === id ? null : current))
      }
      // A recording that will not decode is not a reason to stay silent.
      // EX-011 does the same on the examiner's side. `text` and not the
      // word alone, so the fallback still honours "Read meaning too".
      element.onerror = () => speakAloud(id, text)
      void element.play().catch(() => speakAloud(id, text))
    },
    [supported, speakAloud, voiceName],
  )

  return { supported, voices, voiceName, setVoiceName, speakingId, speak, cancel }
}

/**
 * What to say for a word: the word, and optionally its meaning.
 *
 * The pause matters. Without it a synthesiser runs "atlas a book of maps"
 * together as one phrase, and the listener cannot tell where the word ends
 * and the definition begins — which is the whole point of reading it.
 */
export function spokenText(word: string, meaning: string | null, withMeaning: boolean): string {
  if (!withMeaning || !meaning) return word
  return `${word}. ${meaning}`
}
