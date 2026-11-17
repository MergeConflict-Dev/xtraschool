import { randomUUID } from 'node:crypto'

import type {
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

  counts(classNumber?: number | null): PoolCounts {
    return poolCounts(this.#db, classNumber)
  }

  /** The session in progress, or null. Lets the renderer recover after a reload. */
  current(): SessionView | null {
    if (!this.#session || this.#session.ended) return null
    return this.#session.view()
  }

  start({ scope, startLevel, classNumber, wordsPerLevel }: SessionSetup): ExamResult<SessionView> {
    if (this.#session && !this.#session.ended) {
      return failure(
        'already_running',
        'A session is already running. End it before starting another.',
      )
    }

    try {
      this.#session = new ExamSession({
        id: randomUUID(),
        pool: loadPool(this.#db, scope, classNumber),
        scope,
        classNumber,
        startLevel,
        wordsPerLevel,
        recorder: sqliteRecorder(this.#db),
      })
    } catch (err) {
      if (err instanceof NoWordsError) {
        return failure(
          'no_words',
          `There are no Level ${err.level} words for Class ${classNumber} in this scope. ` +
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

  switchLevel(): ExamResult<SessionView> {
    return this.#running((session) => session.switchLevel())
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

function failure(
  code: 'no_words' | 'already_running' | 'no_session',
  message: string,
): ExamResult<never> {
  return { ok: false, error: { code, message } }
}

export { ExamSession, NoWordsError } from './session'
export type { SessionRecorder } from './session'
export { loadPool, poolCounts } from './pool'
export type { Pool, PoolWord } from './pool'
