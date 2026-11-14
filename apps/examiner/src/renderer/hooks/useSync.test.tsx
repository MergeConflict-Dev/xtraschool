// @vitest-environment jsdom
import { Toaster, toast } from '@extraschool/ui'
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

function Probe({ onSynced, quiet }: { onSynced?: () => void; quiet?: boolean }) {
  const sync = useSync(onSynced)
  return (
    <button type="button" onClick={() => void sync.run(quiet ? { quiet: true } : undefined)}>
      {sync.syncing ? 'Syncing…' : 'Sync words'}
    </button>
  )
}

function mount(onSynced = vi.fn(), quiet = false) {
  render(
    <>
      <Probe onSynced={onSynced} quiet={quiet} />
      <Toaster />
    </>,
  )
  return { onSynced }
}

beforeEach(() => {
  // The toast store is module-level and outlives a render, so a toast from
  // one test is still on screen during the next. Harmless for a test that
  // asserts a toast appeared; fatal for one asserting none did.
  toast.dismissAll()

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

describe('the quiet sync that runs at startup', () => {
  it('says nothing when the list did not change', async () => {
    // Opening the app is not a question, so it does not deserve an answer.
    // "Already up to date." on every launch is the kind of notification
    // that teaches people to ignore notifications.
    vi.mocked(examiner.syncNow).mockResolvedValue({
      ok: true,
      words: { added: 0, updated: 0, deleted: 0 },
      audio: { downloaded: 0, failed: 0 },
    } as never)

    mount(vi.fn(), true)
    await userEvent.click(screen.getByRole('button', { name: /sync/i }))

    await waitFor(() => expect(examiner.syncNow).toHaveBeenCalled())
    expect(screen.queryByText(/already up to date/i)).not.toBeInTheDocument()
  })

  it('still speaks up when words arrived', async () => {
    mount(vi.fn(), true)
    await userEvent.click(screen.getByRole('button', { name: /sync/i }))

    // findAll, because a dismissed toast lingers through its exit
    // animation and would otherwise collide with this one.
    expect((await screen.findAllByText(/2 new/i)).length).toBeGreaterThan(0)
  })

  it('stays silent when the laptop is offline', async () => {
    // The normal state of a laptop in a school hall, and the app is built
    // to run a whole contest that way.
    vi.mocked(examiner.syncNow).mockResolvedValue({
      ok: false,
      reason: 'offline',
    } as never)

    mount(vi.fn(), true)
    await userEvent.click(screen.getByRole('button', { name: /sync/i }))

    await waitFor(() => expect(examiner.syncNow).toHaveBeenCalled())
    expect(screen.queryByText(/no connection/i)).not.toBeInTheDocument()
  })

  it('a sync the examiner asked for still answers either way', async () => {
    vi.mocked(examiner.syncNow).mockResolvedValue({
      ok: true,
      words: { added: 0, updated: 0, deleted: 0 },
      audio: { downloaded: 0, failed: 0 },
    } as never)

    mount()
    await userEvent.click(screen.getByRole('button', { name: /sync/i }))

    expect((await screen.findAllByText(/already up to date/i)).length).toBeGreaterThan(0)
  })
})
