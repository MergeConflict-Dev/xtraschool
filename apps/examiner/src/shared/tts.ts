/**
 * The spoken word that is not an exam word.
 *
 * `EX-017`'s pre-flight proves the sound path works — Piper, the file, the
 * audio element, the speakers — before a room of children is watching. It
 * needs something to say, and what it says cannot be drawn from the word
 * list: the examiner may already be sharing their screen, and a real word
 * read aloud is exam content given away for nothing.
 *
 * So it is fixed, ordinary, and has no bearing on any contest. Change it
 * here and both sides follow; it is deliberately one constant rather than
 * one in the screen and another in the test.
 *
 * It is also long enough to be unmistakable. A one-syllable word played at
 * a low volume is a thing an examiner squints at and guesses about, and the
 * whole point of this check is that it is unambiguous.
 */
export const PREFLIGHT_PHRASE = 'magnificent'

/**
 * What the synthesiser will accept from the renderer.
 *
 * Piper reads one line from stdin, so a newline would end the phrase early
 * and leave the rest to be interpreted as the next request. Nothing in this
 * app sends text an examiner typed, but the renderer is the untrusted side
 * of the bridge by construction, and a limit here costs nothing.
 */
export const MAX_PHRASE_LENGTH = 120

/** Null when the text cannot be spoken safely. */
export function cleanPhrase(text: unknown): string | null {
  if (typeof text !== 'string') return null
  // Control characters and newlines collapse to a single space rather than
  // being rejected: the caller meant a phrase, and refusing one because it
  // arrived with a stray tab helps nobody.
  //
  // Matching control characters is the entire job here -- they are what
  // would split a line on Piper's stdin -- so the rule is turned off for
  // exactly this expression.
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!cleaned || cleaned.length > MAX_PHRASE_LENGTH) return null
  return cleaned
}
