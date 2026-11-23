import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_VOICE, type Voice } from '../../shared/voice'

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

/** How much slower than recorded speed a word may be read. */
export const MIN_RATE = 0.6
export const MAX_RATE = 1.2
// Slower than recorded. A spelling word is not conversation: the child has
// to hear every consonant, and the end of a word is where that is lost.
export const DEFAULT_RATE = 0.8

/** Remembered per installation. Not app_state: main has no use for it, and
 *  a UI preference does not need a round trip to be read. */
const RATE_KEY = 'es.examiner.speechRate'

export function readRate(): number {
  try {
    const stored = Number(window.localStorage.getItem(RATE_KEY))
    return Number.isFinite(stored) && stored >= MIN_RATE && stored <= MAX_RATE
      ? stored
      : DEFAULT_RATE
  } catch {
    return DEFAULT_RATE
  }
}

/**
 * What a loaded clip is filed under in this hook's cache.
 *
 * The voice is in the key, not just the word. Without it, switching voice
 * and replaying the word already on screen served the blob fetched in the
 * old voice: the toggle appeared to do nothing until the next word, which
 * is exactly the case it exists for -- a child who did not catch it.
 */
function cacheKey(wordId: string, voice: Voice): string {
  return `${wordId}:${voice}`
}

interface Loaded {
  /**
   * The audio itself, not a blob URL for it.
   *
   * A URL was cached here until 2026-11-23, and it could be revoked out
   * from under an in-flight fetch: the hook's cleanup revokes every cached
   * URL, and anything still loading then resolves into a URL that no
   * longer exists. The element answers "no supported source" and the word
   * is silent, while the file on disk is perfectly good -- which is what
   * made it so hard to see.
   *
   * React's StrictMode made it routine in development, mounting, cleaning
   * up and mounting again, so any fetch slower than that window lost its
   * URL. That is why only a word's *first* synthesis failed: a word
   * already cached comes back from a file read before the cleanup runs.
   * It is not only a development problem -- ending a session while a word
   * is loading does the same thing.
   *
   * Bytes cannot be revoked. The URL is made at the moment of play and
   * belongs to the element, which is the only thing that uses it.
   */
  bytes: Uint8Array<ArrayBuffer>
  hash: string
  /** Which voice main actually produced, which is not always the one asked. */
  voice?: Voice | undefined
  fellBack?: boolean | undefined
}

export interface SpokenBy {
  voice: Voice
  fellBack: boolean
}

export interface WordAudio {
  /** True while the current word is being spoken, by either path. */
  speaking: boolean
  /** True once a word has been spoken. There is no second source, so this
   *  is really "did Piper produce anything for this word". */
  usingRecording: boolean
  /** Playback speed, 0.6-1.2. A spelling word is often wanted slower. */
  rate: number
  setRate: (value: number) => void
  play: (wordId: string, handlers?: { onStart?: () => void }) => void
  /**
   * Speak a phrase that is not on the word list, for the pre-flight.
   *
   * Separate from `play` because it is a different question: that one
   * asks main for a word it knows about, this one asks it to say
   * something. The two were briefly the same call with a `text`
   * argument nothing read, and the pre-flight's sound check silently
   * never worked as a result.
   */
  say: (text: string, handlers?: { onStart?: () => void }) => void
  /**
   * Which voice actually spoke the last word, once one has been played.
   *
   * Null before anything has been spoken. `fellBack` is true when the
   * examiner asked for the Indian voice and this machine had no recording,
   * so Piper said that one word instead.
   */
  spokenBy: SpokenBy | null
  /** Fetch a word's recording before it is needed. Safe to call repeatedly. */
  preload: (wordId: string) => void
  cancel: () => void
}

/**
 * What the bytes actually are, rather than what the cache used to hold.
 *
 * This was hardcoded to `audio/mpeg` when every recording came from the
 * portal as an MP3. Words are now spoken on this machine and arrive as WAV,
 * and a blob declared `audio/mpeg` holding RIFF data does not decode: the
 * element errors, the hook falls back to the system voice, and the screen
 * still says it is playing the saved recording -- which is exactly as
 * confusing as it sounds. Sniffing the header keeps both working, and keeps
 * working if the portal ever sends MP3s again.
 */
function mediaType(bytes: Uint8Array): string {
  const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
  return riff ? 'audio/wav' : 'audio/mpeg'
}

/**
 * Opens an output stream with near-silence, so the first real word is not
 * clipped by a device waking up. Failures are ignored: this is an
 * optimisation, and a browser that refuses to play before a gesture has
 * cost us nothing.
 */
async function warmOutput(): Promise<void> {
  try {
    const Ctor =
      window.AudioContext ??
      (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return
    const context = new Ctor()
    // Resumed explicitly: an autoplay policy can leave a fresh context
    // suspended, and a suspended context opens no device at all.
    if (context.state === 'suspended') await context.resume()

    const source = context.createBufferSource()
    source.buffer = context.createBuffer(
      1,
      Math.ceil(context.sampleRate * 0.12),
      context.sampleRate,
    )
    const gain = context.createGain()
    // Not exactly zero: some drivers treat a wholly silent stream as idle
    // and stay asleep, which would make this do nothing at all.
    gain.gain.value = 0.0001
    source.connect(gain).connect(context.destination)
    source.start()
    source.onended = () => void context.close().catch(() => undefined)
  } catch {
    // No audio context, no warm-up. The first word is merely as it was.
  }
}

export function useWordAudio(voice: Voice = DEFAULT_VOICE): WordAudio {
  // What actually spoke the last word. Not always what was asked for: an
  // Indian recording that has not reached this machine falls back to Piper
  // for that word alone, and the stage says so.
  const [spokenBy, setSpokenBy] = useState<SpokenBy | null>(null)
  /** The one blob URL the audio element is holding, so it can be replaced. */
  const playing = useRef<string | null>(null)
  // Only the recording's state is held. The synthesiser already
  // reports its own, and `speaking` is derived from whichever is
  // playing -- mirroring one into the other through an effect is a
  // cascading render and a value that is briefly wrong.
  const [recordingPlaying, setRecordingPlaying] = useState(false)
  const [usingRecording, setUsingRecording] = useState(false)
  const [rateState, setRateState] = useState(readRate)
  // Mirrored in a ref so `play` does not need it as a dependency, which
  // would rebuild the callback on every drag of the slider.
  const rate = useRef(rateState)

  // One element, reused. A new Audio() per play leaks a decoder per word,
  // and across a two-hour session that is a real amount of memory.
  const element = useRef<HTMLAudioElement | null>(null)
  const cache = useRef(new Map<string, Loaded>())
  const inFlight = useRef(new Set<string>())

  useEffect(() => {
    const audio = new Audio()
    audio.preload = 'auto'
    element.current = audio

    // Wake the output device before the first word needs it.
    //
    // Windows powers an idle audio endpoint down, and Chromium only opens
    // an output stream when something first plays. Together that clips the
    // start of the first word of a session -- badly on Bluetooth, where the
    // A2DP link also has to come up. Every later word is fine, because the
    // stream is already open by then.
    //
    // The pre-flight's "Play a test word" used to do this by accident. It
    // stopped once that checklist became something an examiner sees only on
    // their first session, so this does it deliberately instead.
    //
    // A moment of near-silence, not a sound: the examiner is looking at the
    // three-second countdown and must not hear this.
    void warmOutput()
    // Captured here rather than read at teardown: a cleanup that reaches
    // through the ref gets whatever is there when it runs, which is not
    // necessarily the map this effect filled.
    const loaded = cache.current

    return () => {
      audio.pause()
      // Blob URLs are held by the document until revoked; a session that ran
      // two hundred words would otherwise keep two hundred of them.
      // Only what the element is holding. The cache keeps bytes, which
      // nothing can revoke, so a fetch still in flight cannot be left
      // pointing at a URL that has been taken away.
      if (playing.current) URL.revokeObjectURL(playing.current)
      playing.current = null
      loaded.clear()
      element.current = null
    }
  }, [])

  /**
   * One cache, two sources.
   *
   * `ask` rather than always calling `getWordAudio`, because the pre-flight
   * needs a phrase that is not a word on the list and that handler can only
   * answer for ids it can look up. Everything downstream — the blob, the
   * revoke, the in-flight guard — is identical, so only the question differs.
   */
  const fetchInto = useCallback(
    async (
      key: string,
      ask: () => Promise<{
        bytes: Uint8Array
        hash: string
        voice?: Voice
        fellBack?: boolean
      } | null>,
    ): Promise<Loaded | null> => {
      const existing = cache.current.get(key)
      if (existing) return existing
      if (inFlight.current.has(key)) return null
      inFlight.current.add(key)

      try {
        const found = await ask()
        if (!found) {
          console.warn(`[audio] ${key}: main returned no audio`)
          return null
        }

        // An empty clip is never a real one, and caching it is worse than
        // having none: the entry sticks, every later play of that word
        // serves the same silence, and only switching voice -- a different
        // key -- appears to fix it. That is exactly how the truncated
        // write presented on 2026-11-23, long after the file itself was
        // whole again.
        if (found.bytes.byteLength === 0) {
          console.warn(`[audio] ${key}: main returned an empty clip; not caching it`)
          return null
        }

        // Copied into a fresh Uint8Array: what arrives over the bridge is a
        // view onto a buffer the structured clone owns, and Blob is happier
        // with something it can hold.
        // `new Uint8Array(length)` rather than a view: this one owns its
        // buffer, which is what Blob wants and what lets it outlive the
        // structured clone it arrived in.
        const bytes = new Uint8Array(found.bytes.byteLength)
        bytes.set(found.bytes)
        const loaded: Loaded = {
          bytes,
          hash: found.hash,
          voice: found.voice,
          fellBack: found.fellBack,
        }

        cache.current.set(key, loaded)
        return loaded
      } catch (err) {
        console.warn(`[audio] ${key}: main could not supply audio: ${String(err)}`)
        return null
      } finally {
        inFlight.current.delete(key)
      }
    },
    [],
  )

  const preload = useCallback(
    (wordId: string) => {
      void fetchInto(cacheKey(wordId, voice), () => window.examiner.getWordAudio(wordId, voice))
    },
    [fetchInto, voice],
  )

  const cancel = useCallback(() => {
    const audio = element.current
    if (audio) {
      audio.pause()
      audio.currentTime = 0
    }
    setRecordingPlaying(false)
  }, [])

  /**
   * Put a loaded clip into the one audio element and start it.
   *
   * Shared by `play` and `say` so the two cannot drift: the play counting,
   * the rate, and the error handling are the same question however the
   * audio was obtained.
   */
  const startLoaded = useCallback(
    (key: string, loaded: Loaded | null, handlers?: { onStart?: () => void }) => {
      // There is no second voice. Every word is spoken by Piper, so a
      // failure is silence and a logged reason rather than the same word in
      // a different accent.
      const giveUp = (why: string) => {
        console.warn(`[audio] ${key}: no audio (${why})`)
        setUsingRecording(false)
      }

      const audio = element.current
      if (!loaded || !audio) {
        giveUp(loaded ? 'no audio element' : 'main returned nothing')
        return
      }

      setUsingRecording(true)
      // Made now and owned by the element. The one it was holding goes
      // only once it has been replaced, so nothing in flight is affected.
      const url = URL.createObjectURL(new Blob([loaded.bytes], { type: mediaType(loaded.bytes) }))
      if (playing.current) URL.revokeObjectURL(playing.current)
      playing.current = url
      audio.src = url
      // Time-stretched, not pitch-shifted: preservesPitch keeps it the same
      // voice, only slower. Doing it here rather than re-synthesising at a
      // different length_scale means the speed can change mid-session and
      // the cache does not multiply by every speed ever chosen.
      audio.preservesPitch = true
      audio.playbackRate = rate.current
      audio.onplaying = () => {
        setRecordingPlaying(true)
        // Counted here rather than on request: a play that produced no
        // sound is not a play, and the engine's asked/not-asked rule rests
        // on this being honest. It is also what makes the pre-flight's tick
        // mean something.
        handlers?.onStart?.()
      }
      audio.onended = () => setRecordingPlaying(false)
      audio.onerror = () => {
        // Main has already checked the file's hash, so this is a codec
        // problem rather than a corrupt file.
        giveUp(`element error: ${audio.error?.code ?? 'unknown'}`)
      }

      void audio.play().catch((err: unknown) => {
        giveUp(`play() rejected: ${String(err)}`)
      })
    },
    [],
  )

  const play = useCallback<WordAudio['play']>(
    (wordId, handlers) => {
      cancel()
      void fetchInto(cacheKey(wordId, voice), () =>
        window.examiner.getWordAudio(wordId, voice),
      ).then((loaded) => {
        if (loaded?.voice) {
          setSpokenBy({ voice: loaded.voice, fellBack: loaded.fellBack === true })
        }
        startLoaded(wordId, loaded, handlers)
      })
    },
    [cancel, fetchInto, startLoaded, voice],
  )

  const say = useCallback<WordAudio['say']>(
    (text, handlers) => {
      cancel()
      // Prefixed so a phrase can never collide with a word id in the cache.
      const key = `phrase:${text}`
      void fetchInto(key, () => window.examiner.sayPhrase(text)).then((loaded) =>
        startLoaded(key, loaded, handlers),
      )
    },
    // No voice here: the pre-flight phrase is spoken by Piper whichever
    // voice is chosen, because it is not a word on the list and so the
    // portal has nothing to generate a recording against.
    [cancel, fetchInto, startLoaded],
  )

  const setRate = useCallback((next: number) => {
    const clamped = Math.min(MAX_RATE, Math.max(MIN_RATE, next))
    rate.current = clamped
    setRateState(clamped)
    // Applied to whatever is sounding, so dragging the control is audible
    // immediately rather than from the next word.
    if (element.current) element.current.playbackRate = clamped
    try {
      window.localStorage.setItem(RATE_KEY, String(clamped))
    } catch {
      // A locked-down profile is not a reason to stop playing words.
    }
  }, [])

  return {
    speaking: recordingPlaying,
    usingRecording,
    rate: rateState,
    setRate,
    play,
    say,
    preload,
    cancel,
    spokenBy,
  }
}
