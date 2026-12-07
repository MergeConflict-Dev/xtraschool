import type { AskedWord, Level } from './exam'

/**
 * What the examiner's card shows (EX-010).
 *
 * A separate, smaller type than `SessionView` on purpose. This one crosses
 * into a window whose entire reason for existing is that it is excluded from
 * screen capture, and the less it carries the less there is to leak if that
 * exclusion ever fails. The stage needs the whole asked list; the card needs
 * the word in front of the examiner and enough context to know where they
 * are.
 */
export interface OverlayCard {
  /** Null between words, and when this level's pool is spent. */
  current: AskedWord | null
  level: Level
  /** Position in the session, as "word n". */
  seq: number
  /** How many have been asked at each level so far. */
  asked: { 1: number; 2: number }
  /** Left to draw at this level, not counting the current word. */
  remaining: number
  /**
   * The word just played had no Indian recording on this machine, so it was
   * read in the fallback voice.
   *
   * On the card rather than on the stage, which is where it used to be. It
   * is a note to the examiner about their own machine -- a room full of
   * children being told the app is missing a file learns nothing it can
   * act on, and the sentence sat under the word for everyone to read.
   *
   * Reset by `pushCard`, so it describes the word in front of the examiner
   * now and not one two words ago.
   */
  fellBack: boolean
}

/** Where the card is, so the stage can tell the examiner. */
export interface OverlayState {
  /** The window exists. False outside a session. */
  open: boolean
  /**
   * Whether `setContentProtection(true)` is actually in force.
   *
   * False means this machine cannot exclude the card from capture — below
   * Windows 10 build 19041, or not Windows at all. EX-017 refuses to start a
   * session in that case, so in the shipped app this is only ever false in
   * development on another platform. It is carried anyway because "the card
   * is hidden from the share" is the one promise this app makes, and a UI
   * that claims it without checking is how that promise gets broken quietly.
   */
  protected: boolean
  /** Index into `displays`, so the stage can offer a pop-out. */
  displayId: number | null
}

export interface DisplaySummary {
  id: number
  label: string
  primary: boolean
  /** The display the stage window is on — the one being shared. */
  hasStage: boolean
}

/**
 * Letter-by-letter, the way an examiner reads a word out.
 *
 * Spaced rather than hyphenated: a hyphen is itself a character a child
 * might try to spell, and "A-T-L-A-S" read aloud has an ambiguity that
 * "A T L A S" does not.
 */
export function spellOut(word: string): string {
  return word.toUpperCase().split('').join(' ')
}

/**
 * Which corner grip is being pulled.
 *
 * `n`/`s` and `w`/`e` name the two edges that move; the opposite two stay
 * where they are. There are no edge-only values on purpose -- the OS sizing
 * border is turned off precisely because an edge is what an examiner
 * catches by accident (main/overlay.ts).
 */
export type OverlayCorner = 'nw' | 'ne' | 'se' | 'sw'
