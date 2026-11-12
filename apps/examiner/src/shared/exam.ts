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

/** What the examiner picks at setup. 'both' means no scope filter at all. */
export type Scope = 'national' | 'state' | 'both'

export const LEVELS: readonly Level[] = [1, 2]

/** One word as it was asked. `seq` is its position in the whole session. */
export interface AskedWord {
  seq: number
  wordId: string
  word: string
  meaning: string | null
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
  classNumber: ClassNumber
  level: Level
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
  classNumber: ClassNumber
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
  both: LevelCounts
}

/** The school classes a session may be run for. Mirrors the portal's 1-12. */
export const CLASSES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const
export type ClassNumber = (typeof CLASSES)[number]

export interface SessionSetup {
  scope: Scope
  startLevel: Level
  /** Only words with this class are drawn. */
  classNumber: ClassNumber
}

/** Why a session could not start. The screen says something different for each. */
/**
 * `unsafe_display` is EX-017's refusal, and the only one here that is
 * about the machine rather than the word list. Below Windows 10 build
 * 19041 the examiner overlay captures as a black rectangle instead of
 * disappearing, which the examiner cannot see and the students can.
 */
export type ExamErrorCode = 'no_words' | 'already_running' | 'no_session' | 'unsafe_display'

export interface ExamError {
  code: ExamErrorCode
  message: string
}

export type ExamResult<T> = { ok: true; value: T } | { ok: false; error: ExamError }
