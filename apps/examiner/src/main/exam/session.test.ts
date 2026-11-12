import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AskedWord, Level, Scope } from '../../shared/exam'
import type { Pool } from './pool'
import { ExamSession, NoWordsError, type SessionRecorder } from './session'

/**
 * The engine, with the database and the clock taken away.
 *
 * What is left is the behaviour an examiner would notice: that a word never
 * comes round twice, that moving on before a word plays leaves no trace of
 * it, and that switching level does not throw away what Level 1 already did.
 */

const START = Date.parse('2026-11-08T10:00:00.000Z')

function word(id: number, text: string, level: Level) {
  // Word ids are the portal's UUIDs since schema v2, so these only have to
  // be distinct strings. The number stays in the signature because every
  // call site reads better as word(1, ...) than word('w1', ...).
  return { id: `w${id}`, word: text, meaning: `${text} means something`, level }
}

function makePool(): Pool {
  return {
    1: [word(1, 'alpha', 1), word(2, 'bravo', 1), word(3, 'charlie', 1)],
    2: [word(11, 'delta', 2), word(12, 'echo', 2)],
  }
}

/** Records every call, so a test can assert what reached the disk. */
function makeRecorder() {
  return {
    begin: vi.fn(),
    wordAsked: vi.fn(),
    playsChanged: vi.fn(),
    end: vi.fn(),
  } satisfies SessionRecorder
}

describe('ExamSession', () => {
  let recorder: ReturnType<typeof makeRecorder>
  let clock: number

  /** Always draws the first word still available, so order is predictable. */
  const first = () => 0

  const start = (
    startLevel: Level = 1,
    scope: Scope = 'both',
    random: () => number = first,
    pool: Pool = makePool(),
  ) =>
    new ExamSession({
      id: 'session-1',
      pool,
      scope,
      classNumber: 5,
      startLevel,
      recorder,
      random,
      now: () => clock,
    })

  beforeEach(() => {
    recorder = makeRecorder()
    clock = START
  })

  describe('starting', () => {
    it('draws the first word and records the session', () => {
      const session = start()

      expect(session.view().current).toMatchObject({ seq: 1, word: 'alpha', level: 1, plays: 0 })
      expect(recorder.begin).toHaveBeenCalledExactlyOnceWith({
        id: 'session-1',
        scope: 'both',
        startedLevel: 1,
        startedAt: new Date(START).toISOString(),
      })
      // Drawn is not asked. Nothing is written until the student hears it.
      expect(recorder.wordAsked).not.toHaveBeenCalled()
    })

    it('starts at level 2 when asked to', () => {
      expect(start(2).view().current).toMatchObject({ word: 'delta', level: 2 })
    })

    it('refuses a level with no words for the scope', () => {
      const empty: Pool = { 1: [], 2: [word(11, 'delta', 2)] }
      expect(() => start(1, 'state', first, empty)).toThrow(NoWordsError)
      // Nothing is recorded for a session that never began.
      expect(recorder.begin).not.toHaveBeenCalled()
    })

    it('puts the current word in the asked list straight away', () => {
      // The stage shows "Word 1" during the countdown, before it plays.
      const view = start().view()
      expect(view.asked[1]).toHaveLength(1)
      expect(view.asked[1][0]).toEqual(view.current)
    })
  })

  describe('playing', () => {
    it('counts plays and writes the word the first time only', () => {
      const session = start()
      session.play()

      expect(recorder.wordAsked).toHaveBeenCalledExactlyOnceWith(
        'session-1',
        expect.objectContaining({ seq: 1, word: 'alpha', plays: 1 }),
        new Date(START).toISOString(),
      )

      session.play()
      session.play()

      expect(session.view().current?.plays).toBe(3)
      expect(recorder.wordAsked).toHaveBeenCalledOnce()
      expect(recorder.playsChanged).toHaveBeenCalledTimes(2)
      expect(recorder.playsChanged).toHaveBeenLastCalledWith('session-1', 1, 3)
    })

    it('does nothing when the level has run out', () => {
      const session = start()
      for (let i = 0; i < 3; i += 1) {
        session.play()
        session.next()
      }

      expect(session.view().current).toBeNull()
      expect(() => session.play()).not.toThrow()
      expect(recorder.wordAsked).toHaveBeenCalledTimes(3)
    })
  })

  describe('drawing without repeats', () => {
    it('never asks the same word twice', () => {
      const session = start(1, 'both', Math.random)
      const seen: string[] = []

      for (let i = 0; i < 3; i += 1) {
        const current = session.view().current
        if (!current) break
        seen.push(current.word)
        session.play()
        session.next()
      }

      expect(seen).toHaveLength(3)
      expect(new Set(seen).size).toBe(3)
      expect([...seen].sort()).toEqual(['alpha', 'bravo', 'charlie'])
    })

    it('leaves no word on the stage once the level is spent', () => {
      const session = start()
      session.play()
      session.next()
      session.play()
      session.next()
      session.play()

      expect(session.view().remaining[1]).toBe(0)

      const view = session.next()
      expect(view.current).toBeNull()
      expect(view.asked[1]).toHaveLength(3)
    })

    it('counts what is left without counting the word on the stage', () => {
      const view = start().view()
      expect(view.remaining).toEqual({ 1: 2, 2: 2 })
    })
  })

  describe('a word the student never heard', () => {
    it('leaves no trace when the examiner moves on', () => {
      const session = start()
      const view = session.next()

      // 'alpha' was drawn and skipped during the countdown. It is not in the
      // asked list, nothing was written, and the next word takes its number.
      expect(view.asked[1]).toHaveLength(1)
      expect(view.current).toMatchObject({ seq: 1, word: 'bravo' })
      expect(recorder.wordAsked).not.toHaveBeenCalled()
    })

    it('stays out of the pool after next, because the examiner moved past it', () => {
      const session = start()
      session.next()
      session.play()
      session.next()
      session.play()

      // alpha skipped, then bravo and charlie asked: the level is now spent.
      expect(session.view().remaining[1]).toBe(0)
      expect(session.next().current).toBeNull()
    })

    it('returns to the pool when the level changes under it', () => {
      // Nothing was wrong with the word; it simply never got its turn.
      const session = start()
      session.switchLevel()

      expect(session.view().level).toBe(2)
      expect(session.view().asked[1]).toHaveLength(0)
      expect(session.view().remaining[1]).toBe(3)

      session.switchLevel()
      expect(session.view().current).toMatchObject({ word: 'alpha' })
    })

    it('is kept once it has been heard, even for a moment', () => {
      const session = start()
      session.play()
      const view = session.switchLevel()

      expect(view.asked[1]).toHaveLength(1)
      expect(view.asked[1][0]).toMatchObject({ word: 'alpha', plays: 1 })
    })
  })

  describe('switching level', () => {
    it('keeps the words already asked, on both sides of the switch', () => {
      const session = start()
      session.play()
      session.next()
      session.play()

      session.switchLevel()
      session.play()

      const view = session.view()
      expect(view.level).toBe(2)
      expect(view.asked[1].map((w) => w.word)).toEqual(['alpha', 'bravo'])
      expect(view.asked[2].map((w) => w.word)).toEqual(['delta'])

      session.switchLevel()
      const back = session.view()
      expect(back.level).toBe(1)
      // The two Level 1 words already asked are still asked and still out of
      // the pool, so the only word left is what gets drawn -- and that newly
      // drawn word joins the list immediately, which is the third entry.
      expect(back.asked[1].map((w) => w.word)).toEqual(['alpha', 'bravo', 'charlie'])
      expect(back.current).toMatchObject({ word: 'charlie', plays: 0 })
      expect(back.remaining[1]).toBe(0)
    })

    it('numbers words across the whole session, not per level', () => {
      const session = start()
      session.play()
      session.switchLevel()
      session.play()

      expect(session.view().asked[1][0]?.seq).toBe(1)
      expect(session.view().asked[2][0]?.seq).toBe(2)
    })

    it('switches to a level with nothing in it without falling over', () => {
      const session = start(1, 'both', first, { 1: [word(1, 'alpha', 1)], 2: [] })
      session.play()

      const view = session.switchLevel()
      expect(view.level).toBe(2)
      expect(view.current).toBeNull()
      expect(view.asked[1]).toHaveLength(1)
    })
  })

  describe('ending', () => {
    it('records the end and counts what happened', () => {
      const session = start()
      session.play()
      session.play() // one replay
      session.next()
      session.play()
      session.switchLevel()
      session.play()

      clock = START + 7 * 60_000
      const summary = session.end()

      expect(recorder.end).toHaveBeenCalledExactlyOnceWith(
        'session-1',
        new Date(clock).toISOString(),
      )
      expect(summary.counts).toEqual({ level1: 2, level2: 1, total: 3, replays: 1 })
      expect(summary.durationMinutes).toBe(7)
      expect(summary.asked[1].map((w: AskedWord) => w.word)).toEqual(['alpha', 'bravo'])
    })

    it('drops a word that was on the stage but never heard', () => {
      const session = start()
      session.play()
      session.next()

      const summary = session.end()
      expect(summary.counts.total).toBe(1)
      expect(summary.asked[1].map((w: AskedWord) => w.word)).toEqual(['alpha'])
    })

    it('never reports a session as having taken no time', () => {
      const session = start()
      session.play()
      clock = START + 20_000

      expect(session.end().durationMinutes).toBe(1)
    })

    it('counts a replay only from the second hearing', () => {
      const session = start()
      session.play()
      session.next()
      session.play()
      session.play()
      session.play()

      expect(session.end().counts.replays).toBe(2)
    })

    it('can be ended twice without ending twice', () => {
      const session = start()
      session.play()
      const first = session.end()
      const again = session.end()

      expect(recorder.end).toHaveBeenCalledOnce()
      expect(again.endedAt).toBe(first.endedAt)
      expect(session.ended).toBe(true)
    })

    it('stops recording once it has ended', () => {
      const session = start()
      session.play()
      session.end()
      session.play()

      expect(recorder.wordAsked).toHaveBeenCalledOnce()
      expect(recorder.playsChanged).not.toHaveBeenCalled()
    })
  })
})
