import { randomUUID } from 'node:crypto'

import { classChoiceLabel, classesIn, DEFAULT_WORDS_PER_LEVEL } from '../../shared/exam'
import type {
  ClassChoice,
  ExamErrorCode,
  ExamResult,
  PoolCounts,
  SessionSetup,
  SessionSummary,
  SessionView,
} from '../../shared/exam'
import type { Database } from '../db'
import { loadPool, poolCounts } from './pool'
import { sqliteRecorder } from './recorder'
import { ExamSession, NoWordsError } from './session'

/**
 * Holds the one session that can be running, and nothing else.
 *
 * One at a time is the product: one student, one examiner, one stage. A
 * second session would share the database and the audio device with the
 * first, and the examiner would have no way to tell which one the stage was
 * showing.
 */
export class ExamService {
  readonly #db: Database
  #session: ExamSession | null = null

  constructor(db: Database) {
    this.#db = db
  }

  counts(choice?: ClassChoice | null): PoolCounts {
    return poolCounts(this.#db, choice == null ? null : classesIn(choice))
  }

  /** The session in progress, or null. Lets the renderer recover after a reload. */
  current(): SessionView | null {
    if (!this.#session || this.#session.ended) return null
    return this.#session.view()
  }

  start({ scope, startLevel, classChoice }: SessionSetup): ExamResult<SessionView> {
    if (this.#session && !this.#session.ended) {
      return failure(
        'already_running',
        'A session is already running. End it before starting another.',
      )
    }

    try {
      this.#session = new ExamSession({
        id: randomUUID(),
        pool: loadPool(this.#db, scope, classesIn(classChoice)),
        scope,
        classChoice,
        startLevel,
        // The competition's number, not a choice. The session still carries
        // it -- the round intro states it, and an uploaded session records
        // what it ran -- but there is nothing left that can set it.
        wordsPerLevel: DEFAULT_WORDS_PER_LEVEL,
        recorder: sqliteRecorder(this.#db),
      })
    } catch (err) {
      if (err instanceof NoWordsError) {
        return failure(
          'no_words',
          `There are no Round ${err.level} words for ${classChoiceLabel(classChoice)} in this scope. ` +
            'Sync the word list, check the class, or start at the other level.',
        )
      }
      throw err
    }

    return { ok: true, value: this.#session.view() }
  }

  play(): ExamResult<SessionView> {
    return this.#running((session) => session.play())
  }

  next(): ExamResult<SessionView> {
    return this.#running((session) => session.next())
  }

  advanceLevel(): ExamResult<SessionView> {
    // Checked before the call rather than catching what session throws: a
    // refusal the renderer can read beats an exception crossing the IPC
    // boundary, where it would arrive as an unhandled rejection.
    const session = this.#session
    if (session && session.level === 2) {
      return failure('level_is_final', 'Round 2 is the last round of this session.')
    }
    return this.#running((s) => s.advanceLevel())
  }

  end(): ExamResult<SessionSummary> {
    const session = this.#session
    if (!session) return failure('no_session', 'There is no session to end.')
    return { ok: true, value: session.end() }
  }

  /** The summary of the session that just ended, for the summary screen. */
  summary(): ExamResult<SessionSummary> {
    const session = this.#session
    if (!session) return failure('no_session', 'There is no session to summarise.')
    return { ok: true, value: session.summary() }
  }

  #running(action: (session: ExamSession) => SessionView): ExamResult<SessionView> {
    const session = this.#session
    if (!session || session.ended) {
      return failure('no_session', 'There is no session running.')
    }
    return { ok: true, value: action(session) }
  }
}

function failure(code: ExamErrorCode, message: string): ExamResult<never> {
  return { ok: false, error: { code, message } }
}

export { ExamSession, NoWordsError } from './session'
export type { SessionRecorder } from './session'
export { loadPool, poolCounts } from './pool'
export type { Pool, PoolWord } from './pool'
