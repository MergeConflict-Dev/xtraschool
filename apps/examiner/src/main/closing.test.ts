import { beforeEach, describe, expect, it, vi } from 'vitest'

import { closeStageWith, type Closable } from './closing'

/**
 * Closing the stage, with a session running.
 *
 * The bug this covers was reported from use: the examiner card stayed on
 * screen, the app could not be reopened, and Task Manager was the only way
 * out. None of the three causes had a test, and the one that mattered most
 * -- that the app is *able* to quit afterwards -- is the one furthest from
 * the code that broke.
 */

const { closeOverlay } = vi.hoisted(() => ({ closeOverlay: vi.fn() }))
vi.mock('./overlay', () => ({ closeOverlay }))

type Handler = (event: { preventDefault: () => void }) => void

/** Just enough BrowserWindow to drive `close` and `closed`. */
function fakeStage() {
  const handlers = new Map<string, Handler[]>()
  let destroyed = false
  let closes = 0

  const stage = {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler])
      return stage
    },
    isDestroyed: () => destroyed,
    close() {
      closes += 1
      stage.emit('close')
    },
    /** What Electron does once a close is not prevented. */
    finish() {
      destroyed = true
      stage.emit('closed')
    },
    emit(name: string) {
      let prevented = false
      for (const handler of handlers.get(name) ?? []) {
        handler({ preventDefault: () => (prevented = true) })
      }
      return prevented
    },
    get closes() {
      return closes
    },
  }
  return stage
}

function fakeExam(running: boolean): Closable & { ended: number } {
  let live = running
  return {
    ended: 0,
    current: () => (live ? { id: 's1' } : null),
    end() {
      this.ended += 1
      live = false
      return { ok: true }
    },
  }
}

beforeEach(() => {
  closeOverlay.mockClear()
})

describe('closing with no session running', () => {
  it('does not ask, and closes straight away', () => {
    const stage = fakeStage()
    const ask = vi.fn()
    closeStageWith(stage as never, fakeExam(false), ask)

    expect(stage.emit('close')).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('still takes the card with it', () => {
    // The card can outlive a session: an examiner who ends one and then
    // closes the window has no session running, and the old overlay has to
    // go anyway or the app will not quit.
    const stage = fakeStage()
    closeStageWith(stage as never, fakeExam(false))
    stage.finish()
    expect(closeOverlay).toHaveBeenCalledOnce()
  })
})

describe('closing while a session is running', () => {
  it('asks first, and a refusal keeps the window', async () => {
    // A misclick on X during a contest should not bin the session.
    const stage = fakeStage()
    const exam = fakeExam(true)
    closeStageWith(stage as never, exam, () => false)

    expect(stage.emit('close')).toBe(true)
    await Promise.resolve()
    expect(stage.closes).toBe(0)
    expect(exam.ended).toBe(0)
    expect(closeOverlay).not.toHaveBeenCalled()
  })

  it('closes once the examiner agrees, and only asks once', async () => {
    const stage = fakeStage()
    const ask = vi.fn(() => true)
    closeStageWith(stage as never, fakeExam(true), ask)

    stage.emit('close')
    await Promise.resolve()
    await Promise.resolve()

    expect(stage.closes).toBe(1)
    // The second close must go through rather than ask again: close()
    // re-enters the same handler, and a loop here is a window that can
    // never be shut.
    expect(ask).toHaveBeenCalledOnce()
  })

  it('records the session rather than losing it', () => {
    // Before this, a session abandoned by closing the window was never
    // written down and the child's results simply vanished.
    const stage = fakeStage()
    const exam = fakeExam(true)
    closeStageWith(stage as never, exam)

    stage.finish()
    expect(exam.ended).toBe(1)
  })

  it('takes the card with it, which is what lets the app quit', () => {
    // The whole bug: the card is a window, so while it is open
    // `window-all-closed` never fires, the app never quits, and the
    // single-instance lock is never released.
    const stage = fakeStage()
    closeStageWith(stage as never, fakeExam(true))

    stage.finish()
    expect(closeOverlay).toHaveBeenCalledOnce()
  })

  it('closes the card even when the session will not end', () => {
    // Losing the record is bad. Refusing to quit, and sending the examiner
    // to Task Manager, is worse.
    const stage = fakeStage()
    const exam = fakeExam(true)
    exam.end = () => {
      throw new Error('disk full')
    }
    closeStageWith(stage as never, exam)

    expect(() => stage.finish()).not.toThrow()
    expect(closeOverlay).toHaveBeenCalledOnce()
  })

  it('ends the session before the card goes', () => {
    // Order matters: the summary is written from the session object, so it
    // has to be whole when end() runs.
    const order: string[] = []
    const stage = fakeStage()
    const exam = fakeExam(true)
    exam.end = () => {
      order.push('end')
      return { ok: true }
    }
    closeOverlay.mockImplementation(() => order.push('overlay'))
    closeStageWith(stage as never, exam)

    stage.finish()
    expect(order).toEqual(['end', 'overlay'])
  })
})
