/**
 * The session, as the renderer sees it.
 *
 * The stage does receive the word text, even at Level 1 where the student
 * must not see it. It has to: the renderer is what plays the audio and what
 * speaks the fallback. Not displaying it is the stage's job (DESIGN.md 4.5),
 * and keeping it off a shared screen is the examiner window's (EX-010).
 *
 * Imports nothing, like the rest of src/shared.
 */

export type Level = 1 | 2

/**
 * What the examiner picks at setup, and the contest the session is run as.
 *
 * A contest is a state one or a national one, never both. There used to be a
 * third choice meaning "no scope filter", which was useful while the word
 * list was one undivided pool; now that Level 1 belongs to the state contest
 * and Level 2 is split between the two, "both" would mix two different
 * rounds into one session.
 */
export type Scope = 'national' | 'state'

/**
 * Both, and the order they are offered in.
 *
 * Here rather than spelled out at each use: main validates what crosses the
 * contextBridge against it, and the setup screen filters it by what the
 * portal allows. Two copies that drifted would be a scope the screen offers
 * and main refuses.
 */
export const SCOPES = ['state', 'national'] as const satisfies readonly Scope[]

/** How a contest is named on screen, wherever it is named. */
export const SCOPE_LABEL: Record<Scope, string> = {
  state: 'State Level',
  national: 'National Level',
}

export const LEVELS: readonly Level[] = [1, 2]

/** One word as it was asked. `seq` is its position in the whole session. */
export interface AskedWord {
  seq: number
  wordId: string
  word: string
  meaning: string | null
  /**
   * Set only for the national first round, where it is what the student
   * sees. Null everywhere else.
   */
  phonetic: string | null
  level: Level
  /** Times the student heard it. 1 is the first play, not a replay. */
  plays: number
}

export interface LevelCounts {
  1: number
  2: number
}

export interface SessionView {
  id: string
  scope: Scope
  classChoice: ClassChoice
  level: Level
  /** This session's Round 1 length, so the intro can state the real count. */
  wordsPerLevel: number
  startedAt: string
  /**
   * The word on the stage now, or null when this level's pool is spent.
   * Present in `asked` as well, from the moment it is drawn.
   */
  current: AskedWord | null
  asked: Record<Level, AskedWord[]>
  /** Words left to draw at each level, not counting the current one. */
  remaining: LevelCounts
}

export interface SessionSummary {
  id: string
  scope: Scope
  classChoice: ClassChoice
  /**
   * Carried so "Next student" runs the same round as the last one.
   *
   * It is a property of how the evening is being run rather than of the
   * session that just ended, and without it here the next child would
   * silently get the default -- which an examiner who set fifteen would
   * discover at the eleventh word.
   */
  wordsPerLevel: number
  /**
   * The level the examiner set up, not the one the session drifted to.
   *
   * "Next student" restarts the evening's round, so it needs what was
   * configured. Reading the level off the session that just ended made
   * the next child inherit the last child's progress: a student moved to
   * Level 2 early and ended there handed Level 2 to the child after them,
   * who had not been asked a single Level 1 word.
   */
  startLevel: Level
  startedAt: string
  endedAt: string
  /** Nearest minute, never zero: "0 min" reads as though nothing happened. */
  durationMinutes: number
  asked: Record<Level, AskedWord[]>
  counts: {
    level1: number
    level2: number
    total: number
    /**
     * Plays after the first, summed. The prototype's summary labels the
     * plain total "Replays", which counts a word heard once as one replay.
     * A replay is a second hearing, and the number an organiser reads is
     * "how often did this child need it again".
     */
    replays: number
  }
}

/** What the setup screen needs to show counts before anything is chosen. */
export interface PoolCounts {
  national: LevelCounts
  state: LevelCounts
  /**
   * Every word, whatever its scope. A different question from the two
   * above, which mean "words available if you pick this scope" and so can
   * overlap while any row is still marked 'both'.
   *
   * This used to be called `both`, and the ambiguity was real: the same key
   * was read as "the both-scoped words" in one place and "all of them" in
   * another. The home screen's headline number is this one, summed.
   */
  all: LevelCounts
  /**
   * Words that get played aloud and have no recording yet.
   *
   * Zero is the answer the home screen wants to show: every word a child
   * will hear has a voice waiting for it. Anything else means some word in
   * the list falls back to the synthesised British voice mid-session, and
   * the examiner would rather know that before the hall than during it.
   *
   * The national first round is excluded, because nothing is played in it
   * -- the student reads a transcription. Decided on the word the same way
   * the stage decides it, by the presence of a phonetic, so a word that is
   * silent on screen is not counted as a word missing its audio.
   */
  silent: number
}

/** The school classes a session may be run for. Mirrors the portal's 1-12. */
export const CLASSES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const
export type ClassNumber = (typeof CLASSES)[number]

/**
 * What the setup screen offers, which is not one entry per class.
 *
 * Classes 9 to 12 sit together because the portal lists them together:
 * their State Round 1 words are identical, and their two Round 2 lists
 * differ by a handful out of three hundred. An examiner picking between
 * four entries that hold the same words is being asked a question with no
 * answer.
 *
 * National Round 1 is the exception and is the reason this is written
 * down rather than assumed: there the four classes barely overlap, so a
 * merged choice really does widen that pool. That was decided deliberately
 * -- a child in class 9 may be asked a word listed for class 12 -- and
 * undoing it means splitting this entry again, nothing more.
 */
export const CLASS_CHOICES = [
  { value: '1', label: 'Class 1', classes: [1] },
  { value: '2', label: 'Class 2', classes: [2] },
  { value: '3', label: 'Class 3', classes: [3] },
  { value: '4', label: 'Class 4', classes: [4] },
  { value: '5', label: 'Class 5', classes: [5] },
  { value: '6', label: 'Class 6', classes: [6] },
  { value: '7', label: 'Class 7', classes: [7] },
  { value: '8', label: 'Class 8', classes: [8] },
  { value: '9-12', label: 'Classes 9-12', classes: [9, 10, 11, 12] },
] as const satisfies readonly {
  value: string
  label: string
  classes: readonly ClassNumber[]
}[]

export type ClassChoice = (typeof CLASS_CHOICES)[number]['value']

/** The classes a choice draws from. Always at least one. */
export function classesIn(choice: ClassChoice): readonly ClassNumber[] {
  return (CLASS_CHOICES.find((entry) => entry.value === choice) ?? CLASS_CHOICES[0]).classes
}

/** How a choice is named on screen and in the messages that mention it. */
export function classChoiceLabel(choice: ClassChoice): string {
  return (CLASS_CHOICES.find((entry) => entry.value === choice) ?? CLASS_CHOICES[0]).label
}

/** Whether a string off the wire is one of the choices. */
export function isClassChoice(value: unknown): value is ClassChoice {
  return CLASS_CHOICES.some((entry) => entry.value === value)
}

/**
 * How many words Round 1 asks before Round 2 begins by itself.
 *
 * Ten is the competition's own number: the round deck says "This round
 * consists of 10 words" above Level 1. **Not settable.** It was, on the
 * theory that a practice evening is not a contest -- but the number it was
 * set to was then the one thing on the setup screen that could make a
 * contest run wrong, and nobody was ever meant to change it. A control
 * whose only correct value is its default is a control that can only be
 * got wrong.
 *
 * Round 2 is **not** ended by this. The same deck calls Level 2 "a minimum
 * of 10 words", and whether an eleventh is asked is the examiner's
 * judgement on the night -- a round that stopped itself would take that
 * decision away and end a contest early.
 */
export const DEFAULT_WORDS_PER_LEVEL = 10

export interface SessionSetup {
  scope: Scope
  startLevel: Level
  /** Only words in this choice's classes are drawn. */
  classChoice: ClassChoice
}

/** Why a session could not start. The screen says something different for each. */
/**
 * `unsafe_display` is EX-017's refusal, and the only one here that is
 * about the machine rather than the word list. Below Windows 10 build
 * 19041 the examiner overlay captures as a black rectangle instead of
 * disappearing, which the examiner cannot see and the students can.
 */
export type ExamErrorCode =
  | 'no_words'
  | 'already_running'
  | 'no_session'
  | 'unsafe_display'
  // Asked to advance past the last level. The stage stops offering the
  // control at Level 2, so this is the main process refusing rather
  // than trusting it -- a silent no-op would look like a dead button.
  | 'level_is_final'

export interface ExamError {
  code: ExamErrorCode
  message: string
}

export type ExamResult<T> = { ok: true; value: T } | { ok: false; error: ExamError }
