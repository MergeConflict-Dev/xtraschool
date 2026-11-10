import { useCallback, useEffect, useRef, useState } from 'react'

import { useSpeech, type Speech } from './useSpeech'

/**
 * Playing a word (EX-011).
 *
 * The cached MP3 first, the synthesiser only when there is not one. That
 * order is the point of the whole feature: every student in the country has
 * to hear the same voice saying the word the same way, and a synthesiser
 * reading from whatever voices happen to be installed on an examiner's
 * laptop cannot promise that. On the machine this was written on, Electron
 * offers three voices and all three are en-US.
 *
 * It also has to work with the network down, which is why the file is on
 * disk rather than streamed.
 *
 * **The next word is fetched while the current one is being spelled.** A
 * child takes fifteen seconds to spell a word and the fetch takes
 * milliseconds, so there is no reason for the examiner to ever wait -- and
 * the one time they would is the one time it matters, with a room watching.
 *
 * **The play is counted when sound actually starts**, not when it is
 * requested, for both paths. The engine's rule that an unheard word was
 * never asked is only honest if this is.
 */

interface Loaded {
  url: string
  hash: string
}

export interface WordAudio {
  /** True while the current word is being spoken, by either path. */
  speaking: boolean
  /** False when the current word is playing through the synthesiser. */
  usingRecording: boolean
  /** The speech engine, for the stage's voice picker and its warning. */
  speech: Speech
  play: (wordId: string, text: string, handlers?: { onStart?: () => void }) => void
  /** Fetch a word's recording before it is needed. Safe to call repeatedly. */
  preload: (wordId: string) => void
  cancel: () => void
}

export function useWordAudio(): WordAudio {
  const speech = useSpeech()
  // Only the recording's state is held. The synthesiser already
  // reports its own, and `speaking` is derived from whichever is
  // playing -- mirroring one into the other through an effect is a
  // cascading render and a value that is briefly wrong.
  const [recordingPlaying, setRecordingPlaying] = useState(false)
  const [usingRecording, setUsingRecording] = useState(false)

  // One element, reused. A new Audio() per play leaks a decoder per word,
  // and across a two-hour session that is a real amount of memory.
  const element = useRef<HTMLAudioElement | null>(null)
  const cache = useRef(new Map<string, Loaded>())
  const inFlight = useRef(new Set<string>())

  useEffect(() => {
    const audio = new Audio()
    audio.preload = 'auto'
    element.current = audio
    // Captured here rather than read at teardown: a cleanup that reaches
    // through the ref gets whatever is there when it runs, which is not
    // necessarily the map this effect filled.
    const loaded = cache.current

    return () => {
      audio.pause()
      // Blob URLs are held by the document until revoked; a session that ran
      // two hundred words would otherwise keep two hundred of them.
      for (const entry of loaded.values()) URL.revokeObjectURL(entry.url)
      loaded.clear()
      element.current = null
    }
  }, [])

  const fetchInto = useCallback(async (wordId: string): Promise<Loaded | null> => {
    const existing = cache.current.get(wordId)
    if (existing) return existing
    if (inFlight.current.has(wordId)) return null
    inFlight.current.add(wordId)

    try {
      const found = await window.examiner.getWordAudio(wordId)
      if (!found) return null

      // Copied into a fresh Uint8Array: what arrives over the bridge is a
      // view onto a buffer the structured clone owns, and Blob is happier
      // with something it can hold.
      const blob = new Blob([new Uint8Array(found.bytes)], { type: 'audio/mpeg' })
      const loaded: Loaded = { url: URL.createObjectURL(blob), hash: found.hash }

      const stale = cache.current.get(wordId)
      if (stale) URL.revokeObjectURL(stale.url)
      cache.current.set(wordId, loaded)
      return loaded
    } catch {
      // Main said no, or the channel is gone. The synthesiser covers it.
      return null
    } finally {
      inFlight.current.delete(wordId)
    }
  }, [])

  const preload = useCallback(
    (wordId: string) => {
      void fetchInto(wordId)
    },
    [fetchInto],
  )

  const cancel = useCallback(() => {
    const audio = element.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
    }
    speech.cancel()
    setRecordingPlaying(false)
  }, [speech])

  const play = useCallback<WordAudio['play']>(
    (wordId, text, handlers) => {
      cancel()

      const speak = () => {
        setUsingRecording(false)
        // No setSpeaking here: useSpeech reports its own state, and
        // `speaking` below reads whichever source is playing.
        speech.speak(text, { onStart: () => handlers?.onStart?.() })
      }

      void fetchInto(wordId).then((loaded) => {
        const audio = element.current
        if (!loaded || !audio) {
          speak()
          return
        }

        setUsingRecording(true)
        audio.src = loaded.url
        audio.onplaying = () => {
          setRecordingPlaying(true)
          // Counted here rather than on request: a play that produced no
          // sound is not a play, and the engine's asked/not-asked rule
          // rests on this being honest.
          handlers?.onStart?.()
        }
        audio.onended = () => setRecordingPlaying(false)
        audio.onerror = () => {
          // The file decoded badly. Main has already checked its hash, so
          // this is a codec problem rather than a corrupt download -- the
          // synthesiser is still a word the child can hear.
          console.warn(`[audio] ${wordId}: could not be played; using the fallback voice`)
          speak()
        }

        void audio.play().catch(() => {
          speak()
        })
      })
    },
    [cancel, fetchInto, speech],
  )

  // Derived, so the orb pulses for both paths without either having to
  // tell the other what it is doing.
  const speaking = usingRecording ? recordingPlaying : speech.speaking

  return { speaking, usingRecording, speech, play, preload, cancel }
}
