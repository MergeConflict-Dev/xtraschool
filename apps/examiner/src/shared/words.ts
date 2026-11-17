import type { Level, Scope } from './exam'

/**
 * The word list as the screen reads it (EX-006).
 *
 * Fifteen rows at a time, filtered in SQL. The renderer never holds the
 * whole list: a national word list is a few thousand rows, and a table that
 * keeps all of them to show fifteen is a table that gets slower every season
 * for no benefit anybody can see.
 */

export interface WordQuery {
  /** Matched against the word and its meaning. Empty means no filter. */
  q: string
  level: Level | 'all'
  /** 'national' includes words marked 'both', the same rule the exam pool
   *  and the portal both use. 'all' is no filter at all. */
  scope: Scope | 'all'
  /** 1-based. Clamped in main, so a stale page number cannot show an empty
   *  table that reads as "no matches". */
  page: number
}

export interface WordRow {
  id: string
  word: string
  meaning: string | null
  level: Level
  /** The school class the word belongs to, or null if the portal has not
   *  set one. A word with no class is never drawn into a session. */
  classNumber: number | null
  /**
   * The transcription shown in the national first round, or null.
   *
   * On this screen because for that round it is the only thing on the row
   * that says whether the word is ready: there is no audio to cache and no
   * meaning to read, so a word without one cannot be asked at all.
   */
  phonetic: string | null
  /**
   * What the word is marked as, which is not the same set as what an
   * examiner may choose. Words imported before the contest split are still
   * marked 'both' until the migration has run and this machine has synced
   * it, and this screen exists precisely to show what the machine holds --
   * so it has to be able to say so. Narrows to `Scope` once no row does.
   */
  scope: Scope | 'both'
  /** The portal's version. Shown because it is how a person checks whether
   *  the machine has the edit they just made. */
  version: number
  /** The portal has audio for this word. False means PT-039 has not
   *  generated it yet, which is not this machine's problem. */
  hasAudio: boolean
  /** The MP3 is on this machine. False with hasAudio true is the case that
   *  matters: the word will fall back to the synthesised voice. */
  cached: boolean
}

export interface WordPage {
  rows: WordRow[]
  total: number
  page: number
  pageSize: number
}
