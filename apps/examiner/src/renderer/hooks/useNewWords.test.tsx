// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import { POLL_MS, useNewWords } from './useNewWords'

/**
 * The 60-second poll (EX-005).
 *
 * All three things worth testing are about a machine that runs all day in a
 * school hall: that it stops during a session, that a failed poll says
 * nothing and keeps what it knew, and that it does not wait a full minute
 * before its first ask.
 */

const examiner = { checkForUpdates: vi.fn() } as unknown as ExaminerApi

function Probe({ paused = false }: { paused?: boolean }) {
  const { pending, refresh } = useNewWords({ paused })
  return (
    <div>
      <span data-testid="pending">{pending}</span>
      <button onClick={refresh}>refresh</button>
    </div>
  )
}

function pending(): number {
  return Number(screen.getByTestId('pending').textContent)
}

beforeEach(() => {
  vi.useRealTimers()
  vi.mocked(examiner.checkForUpdates).mockResolvedValue({ hasUpdates: false, pending: 0 })
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

describe('useNewWords', () => {
  it('asks immediately rather than waiting a minute', async () => {
    // Waiting is a minute of an examiner looking at a list they have been
    // told is out of date.
    vi.mocked(examiner.checkForUpdates).mockResolvedValue({ hasUpdates: true, pending: 3 })
    render(<Probe />)
    await act(async () => {})
    expect(examiner.checkForUpdates).toHaveBeenCalledOnce()
    expect(pending()).toBe(3)
  })

  it('asks again on the interval', async () => {
    vi.useFakeTimers()
    render(<Probe />)
    await act(async () => {})
    expect(examiner.checkForUpdates).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS)
    })
    expect(examiner.checkForUpdates).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('does not poll at all while a session runs', async () => {
    // Main refuses it anyway, but stopping the timer means the app is not
    // waking every minute to be told no for the length of a contest.
    vi.useFakeTimers()
    render(<Probe paused />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    })
    expect(examiner.checkForUpdates).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('starts polling again once the session ends', async () => {
    vi.useFakeTimers()
    const { rerender } = render(<Probe paused />)
    await act(async () => {})
    expect(examiner.checkForUpdates).not.toHaveBeenCalled()

    rerender(<Probe paused={false} />)
    await act(async () => {})
    expect(examiner.checkForUpdates).toHaveBeenCalledOnce()
    vi.useRealTimers()
  })

  it('keeps the count it had when a poll cannot be made', async () => {
    // Null means offline or a session is running. Claiming zero would make
    // the badge disappear for the wrong reason.
    vi.mocked(examiner.checkForUpdates).mockResolvedValueOnce({ hasUpdates: true, pending: 5 })
    vi.useFakeTimers()
    render(<Probe />)
    await act(async () => {})
    expect(pending()).toBe(5)

    vi.mocked(examiner.checkForUpdates).mockResolvedValue(null)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS)
    })
    expect(pending()).toBe(5)
    vi.useRealTimers()
  })

  it('says nothing when the poll throws', async () => {
    // Offline is the normal state of this laptop; a message about it every
    // sixty seconds is how an examiner learns to ignore messages.
    vi.mocked(examiner.checkForUpdates).mockRejectedValue(new Error('offline'))
    render(<Probe />)
    await act(async () => {})
    expect(pending()).toBe(0)
  })

  it('stops asking after it is unmounted', async () => {
    vi.useFakeTimers()
    const { unmount } = render(<Probe />)
    await act(async () => {})
    unmount()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    })
    expect(examiner.checkForUpdates).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
