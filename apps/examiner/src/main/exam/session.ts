import type {
  AskedWord,
  ClassChoice,
  Level,
  Scope,
  SessionSummary,
  SessionView,
} from '../../shared/exam'
import type { Pool } from './pool'

/**
 * One student's session.
 *
 * Held in memory and written through to SQLite as it goes, rather than saved
 * at the end: a session that ends because the laptop died is exactly the
 * session nobody can re-run, and the child has gone home. EX-012 uploads what
 * is on disk, so what is on disk has to be true at every moment.
 *
 * The rule that shapes most of this: **a word the student never heard was not
 * asked.** It is drawn, it sits on the stage during the countdown, and if the
 * examiner moves on before it plays it leaves no trace -- not in the asked
 * list, not in the summary, not in the database. The three ways to leave a
 * word differ only in whether it can come back:
 *
 *   next()        it stays out of the pool. The examiner moved past it on
 *                 purpose, and offering it again a minute later would look
 *                 like the app ignored them.
 *   advanceLevel() it returns to the pool. Nothing was wrong with the word;
 *                 the level changed under it, and it never had its turn.
 *   end()         moot, but it returns to the pool for consistency.
 */

export class NoWordsError extends Error {
  constructor(
    readonly level: Level,
    readonly scope: Scope,
  ) {
    super(`No level ${level} words for scope ${scope}`)
    this.name = 'NoWordsError'
  }
}

/**
 * Where a session goes as it happens. A port, so the engine's tests do not
 * need a database and the database's test does not need an engine.
 */
export interface SessionRecorder {
  begin(session: { id: string; scope: Scope; startedLevel: Level; startedAt: string }): void
  /** Called the first time a word is played, never on the draw. */
  wordAsked(sessionId: string, word: AskedWord, askedAt: string): void
  /** Called on every play after the first. */
  playsChanged(sessionId: string, seq: number, plays: number): void
  end(sessionId: string, endedAt: string): void
}

export interface ExamSessionOptions {
  id: string
  pool: Pool
  scope: Scope
  classChoice: ClassChoice
  startLevel: Level
  /** Words asked at Round 1 before Round 2 begins by itself. */
  wordsPerLevel: number
  recorder: SessionRecorder
  /** Injected so a test can draw a known word instead of hoping. */
  random?: () => number
  now?: () => number
}

export class ExamSession {
  readonly id: string
  readonly scope: Scope
  readonly classChoice: ClassChoice
  readonly startedAt: string

  readonly #pool: Pool
  readonly #wordsPerLevel: number
  readonly #recorder: SessionRecorder
  readonly #random: () => number
  readonly #now: () => number

  /** Word ids drawn in this session, across both levels. */
  readonly #used = new Set<string>()
  readonly #asked: Record<Level, AskedWord[]> = { 1: [], 2: [] }

  #level: Level
  /** What was configured, kept unchanged as `#level` moves. */
  readonly startLevel: Level
  #seq = 0
  #current: AskedWord | null = null
  #endedAt: string | null = null

  constructor({
    id,
    pool,
    scope,
    classChoice,
    startLevel,
    wordsPerLevel,
    recorder,
    random = Math.random,
    now = Date.now,
  }: ExamSessionOptions) {
    if (pool[startLevel].length === 0) throw new NoWordsError(startLevel, scope)

    this.id = id
    this.scope = scope
    this.classChoice = classChoice
    this.#pool = pool
    this.#wordsPerLevel = wordsPerLevel
    this.#recorder = recorder
    this.#random = random
    this.#now = now
    this.#level = startLevel
    this.startLevel = startLevel
    this.startedAt = new Date(now()).toISOString()

    // Written before the first word. A session that crashes after one word
    // should still be a session, not an orphaned row of asked words.
    recorder.begin({ id, scope, startedLevel: startLevel, startedAt: this.startedAt })
    this.#draw()
  }

  get level(): Level {
    return this.#level
  }

  get ended(): boolean {
    return this.#endedAt !== null
  }

  // --------------------------------------------------------------- playing

  /** Records that the student heard the current word. */
  play(): SessionView {
    const current = this.#current
    if (current && !this.ended) {
      current.plays += 1
      const askedAt = new Date(this.#now()).toISOString()
      if (current.plays === 1) this.#recorder.wordAsked(this.id, current, askedAt)
      else this.#recorder.playsChanged(this.id, current.seq, current.plays)
    }
    return this.view()
  }

  next(): SessionView {
    this.#release({ returnToPool: false })

    // Level 1 is a fixed round: the deck says ten words, and when the tenth
    // is done the contest moves on. Level 2 is "a minimum of ten" and ends
    // when the examiner says so, which is why only one direction is
    // automatic here.
    //
    // Counted on `asked`, not on a tally that `play` or `next` increments.
    // A child who asks to hear a word again has not been asked a second
    // word, and counting plays would end the round early for exactly the
    // children who most needed the repeat.
    //
    // This used to say the count had to survive an examiner looking at
    // Level 2 and coming back. It no longer can -- advanceLevel is one
    // way -- but the reason to count words rather than turns outlived the
    // case that first showed it.
    if (this.#level === 1 && this.#asked[1].length >= this.#wordsPerLevel) {
      this.#level = 2
    }

    this.#draw()
    return this.view()
  }

  /** True once Level 1 has asked its full round. Drives the Level 2 intro. */
  get levelComplete(): boolean {
    return this.#level === 2 && this.#asked[2].length === 0 && this.#asked[1].length > 0
  }

  /**
   * Level 1 to Level 2. One way.
   *
   * This used to toggle, and the stage offered "Back to Level 1" once a
   * session reached Level 2. A contest does not go backwards: the levels
   * are rounds in order, and returning to one that has finished is not
   * something an examiner should be able to do in front of a room, by
   * accident or otherwise.
   *
   * Guarded here as well as hidden on the stage, because the renderer is
   * not the authority on what a session may do -- the same reason voiceSet
   * narrows what it is handed. Callers check the level first; reaching
   * this at Level 2 is a bug, and it says so rather than quietly toggling
   * back.
   *
   * Words already asked stay asked, and stay drawn.
   *
   * The stage now offers this only when Round 1 has run dry -- `current` is
   * null and the fixed ten will never be reached, so `next` cannot advance
   * and End Session would be the only way out. For every other turn the
   * button is gone, because a round that ends itself on the tenth word does
   * not need a control in a hall offering to end it early.
   *
   * So this has one caller and a narrow one. It is not dead code: it is the
   * only exit from a class and scope that hold fewer than ten Round 1 words.
   */
  advanceLevel(): SessionView {
    if (this.#level === 2) {
      throw new Error('advanceLevel: Level 2 is the last level; a session does not go back')
    }
    this.#release({ returnToPool: true })
    this.#level = 2
    this.#draw()
    return this.view()
  }

  end(): SessionSummary {
    if (!this.ended) {
      this.#release({ returnToPool: true })
      this.#endedAt = new Date(this.#now()).toISOString()
      this.#recorder.end(this.id, this.#endedAt)
    }
    return this.summary()
  }

  // ---------------------------------------------------------------- views

  view(): SessionView {
    return {
      id: this.id,
      scope: this.scope,
      classChoice: this.classChoice,
      level: this.#level,
      wordsPerLevel: this.#wordsPerLevel,
      startedAt: this.startedAt,
      current: this.#current ? { ...this.#current } : null,
      asked: { 1: this.#copy(1), 2: this.#copy(2) },
      remaining: { 1: this.#remaining(1), 2: this.#remaining(2) },
    }
  }

  summary(): SessionSummary {
    const asked = { 1: this.#copy(1), 2: this.#copy(2) }
    const all = [...asked[1], ...asked[2]]
    const endedAt = this.#endedAt ?? new Date(this.#now()).toISOString()

    return {
      id: this.id,
      scope: this.scope,
      classChoice: this.classChoice,
      wordsPerLevel: this.#wordsPerLevel,
      startLevel: this.startLevel,
      startedAt: this.startedAt,
      endedAt,
      durationMinutes: Math.max(
        1,
        Math.round((Date.parse(endedAt) - Date.parse(this.startedAt)) / 60_000),
      ),
      asked,
      counts: {
        level1: asked[1].length,
        level2: asked[2].length,
        total: all.length,
        // Plays after the first. A word heard once was not replayed.
        replays: all.reduce((total, word) => total + Math.max(0, word.plays - 1), 0),
      },
    }
  }

  // --------------------------------------------------------------- drawing

  #draw(): void {
    if (this.ended) return

    const available = this.#pool[this.#level].filter((word) => !this.#used.has(word.id))
    if (available.length === 0) {
      // Not an error. The stage says there are no more words at this level
      // and offers the other one, which is a normal way for a level to end.
      this.#current = null
      return
    }

    // Math.min guards the case random() returns exactly 1, which Math.random
    // never does but an injected one can.
    const picked =
      available[Math.min(Math.floor(this.#random() * available.length), available.length - 1)]
    if (!picked) return

    this.#used.add(picked.id)
    this.#seq += 1
    const asked: AskedWord = {
      seq: this.#seq,
      wordId: picked.id,
      word: picked.word,
      meaning: picked.meaning,
      phonetic: picked.phonetic,
      level: this.#level,
      plays: 0,
    }
    this.#asked[this.#level].push(asked)
    this.#current = asked
  }

  /**
   * Lets go of the current word, dropping it entirely if it was never heard.
   *
   * The sequence number is given back too. Nothing was written for an unplayed
   * word, so reusing its number keeps `seq` meaning "the nth word actually
   * asked" rather than leaving a hole that has to be explained later.
   */
  #release({ returnToPool }: { returnToPool: boolean }): void {
    const current = this.#current
    this.#current = null
    if (!current || current.plays > 0) return

    this.#asked[current.level].pop()
    this.#seq -= 1
    if (returnToPool) this.#used.delete(current.wordId)
  }

  #remaining(level: Level): number {
    return this.#pool[level].filter((word) => !this.#used.has(word.id)).length
  }

  #copy(level: Level): AskedWord[] {
    return this.#asked[level].map((word) => ({ ...word }))
  }
}
