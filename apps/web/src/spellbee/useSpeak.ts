import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Saying a word out loud, for an organiser checking the list.
 *
 * Two paths, in the order PT-040's acceptance asks for: the recording the
 * portal generated (`audio_url`), and the browser's own speech synthesis
 * when there is none.
 *
 * Today it is always the second. `audio_url` is a signer seam that returns
 * null until `PT-039` generates the audio and `SH-017` can sign a URL for
 * it, so nothing in the API can hand back a recording yet. The code reads
 * `audio_url` anyway — that is the branch that will light up on its own
 * when those two land, rather than needing to be remembered.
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

export interface Speaker {
  supported: boolean
  voices: SpeechSynthesisVoice[]
  voiceName: string | null
  setVoiceName: (name: string) => void
  /** Which word is sounding, so the row can show it. */
  speakingId: string | null
  /** `src` is the word's recording when it has one; speech otherwise. */
  speak: (id: string, text: string, src?: string | null) => void
  cancel: () => void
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
  const [voiceName, setVoiceName] = useState<string | null>(null)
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
      setVoiceName(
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
      const voice = voices.find((v) => v.name === voiceName)
      if (voice) utterance.voice = voice

      utterance.onstart = () => setSpeakingId(id)
      utterance.onend = () => setSpeakingId((current) => (current === id ? null : current))
      utterance.onerror = () => setSpeakingId((current) => (current === id ? null : current))

      window.speechSynthesis.speak(utterance)
    },
    [supported, voices, voiceName],
  )

  const speak = useCallback(
    (id: string, text: string, src?: string | null) => {
      // Always stop whatever is sounding first. Two utterances queue rather
      // than replace, so pressing play down a list would read every word
      // you had passed on the way.
      if (supported) window.speechSynthesis.cancel()
      audio.current?.pause()

      if (!src) {
        speakAloud(id, text)
        return
      }

      // One reused element rather than one per row: a page of twenty
      // <audio> tags is twenty media decoders for a button most people
      // never press.
      const element = (audio.current ??= new Audio())
      element.src = src
      element.onplaying = () => setSpeakingId(id)
      element.onended = () => setSpeakingId((current) => (current === id ? null : current))
      // A recording that will not decode is not a reason to stay silent.
      // EX-011 does the same on the examiner's side.
      element.onerror = () => speakAloud(id, text)
      void element.play().catch(() => speakAloud(id, text))
    },
    [supported, speakAloud],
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
