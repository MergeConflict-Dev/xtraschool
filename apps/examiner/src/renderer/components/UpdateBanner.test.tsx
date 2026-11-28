// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import type { UpdateReady } from '../../shared/update'
import { UpdateBanner } from './UpdateBanner'

/**
 * The banner tells an examiner something that is already true -- an update
 * is downloaded and will install when they close the app -- and offers to
 * bring that forward.
 *
 * So what is tested is whether it stays quiet when there is nothing to say,
 * whether the button it offers actually quits the app, and what happens
 * when the main process refuses. The refusal is not a theoretical branch:
 * the renderer can be showing this banner on one window while a session is
 * running, and main is the only thing that knows.
 */

const waiting: UpdateReady = { version: '0.1.7', readyAt: '2026-11-28T15:00:00.000Z' }

const examiner = {
  getUpdateReady: vi.fn(),
  onUpdateDownloaded: vi.fn(),
  installUpdate: vi.fn(),
} as unknown as ExaminerApi

beforeEach(() => {
  vi.mocked(examiner.getUpdateReady).mockResolvedValue(null)
  vi.mocked(examiner.onUpdateDownloaded).mockReturnValue(() => undefined)
  vi.mocked(examiner.installUpdate).mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

describe('the update banner', () => {
  it('shows nothing when no update is waiting', async () => {
    render(<UpdateBanner />)

    // Awaited rather than asserted immediately: the component asks main on
    // mount, and a synchronous "nothing rendered" would pass even if the
    // answer arrived and was then drawn.
    await waitFor(() => {
      expect(vi.mocked(examiner.getUpdateReady)).toHaveBeenCalled()
    })
    expect(screen.queryByRole('region', { name: 'Update available' })).not.toBeInTheDocument()
  })

  it('names the version that is waiting', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    render(<UpdateBanner />)

    // The real version, not "an update": an examiner reading a number back
    // over the phone is how a support call gets anywhere.
    expect(await screen.findByText('Version 0.1.7 is ready to install')).toBeInTheDocument()
  })

  it('appears when a download finishes while the app is open', async () => {
    let announce: ((update: UpdateReady) => void) | undefined
    vi.mocked(examiner.onUpdateDownloaded).mockImplementation((listener) => {
      announce = listener
      return () => undefined
    })

    render(<UpdateBanner />)
    await waitFor(() => expect(announce).toBeDefined())

    expect(screen.queryByText(/ready to install/)).not.toBeInTheDocument()
    announce?.(waiting)

    expect(await screen.findByText('Version 0.1.7 is ready to install')).toBeInTheDocument()
  })

  it('says the update installs on its own, so Later is a real answer', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    render(<UpdateBanner />)

    // Without this sentence "Later" reads as "lose the update", and the
    // examiner presses Install now in the two minutes before a contest.
    expect(
      await screen.findByText(/installs on its own when you close the app/),
    ).toBeInTheDocument()
  })

  it('installs when asked', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    const onInstalling = vi.fn()
    render(<UpdateBanner onInstalling={onInstalling} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Install now' }))

    await waitFor(() => expect(onInstalling).toHaveBeenCalled())
    expect(vi.mocked(examiner.installUpdate)).toHaveBeenCalledTimes(1)
  })

  it('goes away on Later and does not install', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    render(<UpdateBanner />)

    await userEvent.click(await screen.findByRole('button', { name: 'Later' }))

    expect(screen.queryByText(/ready to install/)).not.toBeInTheDocument()
    expect(vi.mocked(examiner.installUpdate)).not.toHaveBeenCalled()
  })

  it('explains a refusal instead of looking broken', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    vi.mocked(examiner.installUpdate).mockResolvedValue({
      ok: false,
      reason: 'session-running',
    })
    render(<UpdateBanner />)

    await userEvent.click(await screen.findByRole('button', { name: 'Install now' }))

    // Still on screen, still offering the button, and now saying why
    // nothing happened. A banner that silently did nothing would be read
    // as a broken button.
    expect(await screen.findByText(/Not while a session is running/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Install now' })).toBeEnabled()
  })

  it('survives the install call failing outright', async () => {
    vi.mocked(examiner.getUpdateReady).mockResolvedValue(waiting)
    vi.mocked(examiner.installUpdate).mockRejectedValue(new Error('no ipc'))
    render(<UpdateBanner />)

    await userEvent.click(await screen.findByRole('button', { name: 'Install now' }))

    expect(await screen.findByText(/install when you close the app/)).toBeInTheDocument()
  })
})
