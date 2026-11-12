// @vitest-environment jsdom
import { Toaster } from '@extraschool/ui'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import { useSync } from './useSync'

/**
 * The app's single sync (EX-004).
 *
 * These moved here from WordList.test.tsx when the Sync button moved to the
 * top bar: the behaviour is the same, but it is no longer the word list's.
 * Two components each holding their own `syncing` flag was the thing this
 * hook exists to prevent, so the single-run rule is tested first.
 */

const examiner = {
  getSyncState: vi.fn(),
  syncNow: vi.fn(),
  onSyncProgress: vi.fn(),
} as unknown as ExaminerApi

function Probe({ onSynced }: { onSynced?: () => void }) {
  const sync = useSync(onSynced)
  return (
    <button type="button" onClick={() => void sync.run()}>
      {sync.syncing ? 'Syncing…' : 'Sync words'}
    </button>
  )
}

function mount(onSynced = vi.fn()) {
  render(
    <>
      <Probe onSynced={onSynced} />
      <Toaster />
    </>,
  )
  return { onSynced }
}

beforeEach(() => {
  vi.mocked(examiner.getSyncState).mockResolvedValue({
    lastSyncedAt: null,
    version: 0,
    last: null,
  } as never)
  vi.mocked(examiner.syncNow).mockResolvedValue({
    ok: true,
    words: { added: 2, updated: 0, deleted: 0 },
    audio: { downloaded: 0, failed: 0 },
  } as never)
  vi.mocked(examiner.onSyncProgress).mockReturnValue(() => undefined)
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

describe('useSync', () => {
  it('tells the app the word list changed', async () => {
    // The pool counts live in App and they gate `Set up a session`. Without
    // this the very first sync fills the table and leaves that button
    // disabled, with nothing on screen explaining why. Found by the EX-015
    // end-to-end run, not by any unit test — which is why this one exists.
    const user = userEvent.setup()
    const { onSynced } = mount()

    await user.click(screen.getByRole('button', { name: 'Sync words' }))

    await waitFor(() => expect(onSynced).toHaveBeenCalled())
  })

  it('runs the sync', async () => {
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole('button', { name: 'Sync words' }))

    await waitFor(() => expect(examiner.syncNow).toHaveBeenCalledOnce())
  })

  it('will not start a second sync while one is running', async () => {
    // The whole reason this is a shared hook. Two runs at once would both
    // write, and the only symptom is a word count that settles wrong.
    let release: (value: unknown) => void = () => undefined
    vi.mocked(examiner.syncNow).mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      }) as never,
    )
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole('button', { name: 'Sync words' }))
    await screen.findByRole('button', { name: 'Syncing…' })
    await user.click(screen.getByRole('button', { name: 'Syncing…' }))

    expect(examiner.syncNow).toHaveBeenCalledOnce()
    release({ ok: true, words: { added: 0, updated: 0, deleted: 0 }, audio: { downloaded: 0 } })
  })

  it('reports being offline without alarming anyone', async () => {
    // A laptop in a school hall is offline most of the day.
    vi.mocked(examiner.syncNow).mockResolvedValue({ ok: false, reason: 'offline' } as never)
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole('button', { name: 'Sync words' }))

    // findAll, not find: the Toaster renders the message twice on purpose —
    // once visibly and once into an aria-live region, so a screen reader
    // hears it too.
    const shown = await screen.findAllByText(/words already on this computer still work/)
    expect(shown.length).toBeGreaterThan(0)
  })

  it('subscribes to progress and unsubscribes on unmount', async () => {
    const off = vi.fn()
    vi.mocked(examiner.onSyncProgress).mockReturnValue(off)

    const { unmount } = render(<Probe />)
    await waitFor(() => expect(examiner.onSyncProgress).toHaveBeenCalled())
    unmount()

    expect(off).toHaveBeenCalled()
  })
})
