// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { PoolCounts } from '../../shared/exam'
import type { SyncProgress } from '../../shared/sync'
import type { UseSync } from '../hooks/useSync'
import { Home, remainingTime } from './Home'

/**
 * The screen an examiner lands on.
 *
 * Two things are being tested, and the first matters more than it looks:
 * **the words are not here.** This screen used to carry a searchable table
 * of every word on the machine, open while a laptop faced a room. The rest
 * is whether an examiner can tell, before they start, that the list is
 * present and can be spoken aloud.
 */

const counts: PoolCounts = {
  national: { 1: 14, 2: 18 },
  state: { 1: 18, 2: 11 },
  all: { 1: 4000, 2: 7956 },
  silent: 0,
}

function sync(over: Partial<UseSync> = {}): UseSync {
  return {
    state: { lastSyncedAt: new Date().toISOString() } as UseSync['state'],
    progress: null,
    syncing: false,
    run: vi.fn(),
    refresh: vi.fn(),
    ...over,
  }
}

function progress(over: Partial<SyncProgress> = {}): SyncProgress {
  return {
    phase: 'words',
    words: 147,
    wordsTotal: 13955,
    audio: 428,
    audioTotal: 500,
    ...over,
  }
}

function mount(pool: PoolCounts | null = counts, over: Partial<UseSync> = {}, pending = 0) {
  const onSetUpSession = vi.fn()
  render(
    <Home
      counts={pool}
      onSetUpSession={onSetUpSession}
      sync={sync(over)}
      newWords={{ pending, refresh: vi.fn() }}
    />,
  )
  return { onSetUpSession }
}

describe('the home screen', () => {
  it('does not put the word list in front of a room', () => {
    mount()

    // The table, its search box and its filters. A laptop on this screen is
    // facing children sitting the contest these words are the answers to.
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('says how many words are on this computer', () => {
    mount()
    expect(screen.getByText('11,956')).toBeInTheDocument()
  })

  it('waits before promising a number', () => {
    // A zero here reads as "nothing synced" for as long as the query takes,
    // which is the one wrong answer this screen can give.
    mount(null)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Set up a session/ })).toBeDisabled()
  })

  it('says the audio is ready when every spoken word has a recording', () => {
    mount()
    expect(screen.getByText(/Audio ready/)).toBeInTheDocument()
  })

  it('names the number of words that will fall back to the other voice', () => {
    // Worth knowing before the hall rather than during it.
    mount({ ...counts, silent: 7 })
    expect(screen.getByText(/7 words have no recording/)).toBeInTheDocument()
    expect(screen.queryByText(/Audio ready/)).not.toBeInTheDocument()
  })

  it('reads a single missing recording as one word, not 1 words', () => {
    mount({ ...counts, silent: 1 })
    expect(screen.getByText(/^1 word has no recording/)).toBeInTheDocument()
  })

  it('asks for a sync rather than reporting silence when nothing synced yet', () => {
    mount({ national: { 1: 0, 2: 0 }, state: { 1: 0, 2: 0 }, all: { 1: 0, 2: 0 }, silent: 0 })

    expect(screen.getByText(/No words yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Set up a session/ })).toBeDisabled()
  })

  it('starts the setup screen', async () => {
    const user = userEvent.setup()
    const { onSetUpSession } = mount()

    await user.click(screen.getByRole('button', { name: /Set up a session/ }))

    expect(onSetUpSession).toHaveBeenCalled()
  })

  it('says when the list was last synced', () => {
    mount()
    expect(screen.getByText(/just now/)).toBeInTheDocument()
  })

  it('offers the waiting words on the sync button', () => {
    mount(counts, {}, 12)
    expect(screen.getByRole('button', { name: /12 new words — sync/ })).toBeInTheDocument()
  })

  it('says which step a running sync is on instead of when it last finished', () => {
    mount(counts, { progress: progress({ phase: 'audio' }), syncing: true })

    expect(screen.getByText(/Downloading recordings/)).toBeInTheDocument()
    expect(screen.queryByText(/Last synced/)).not.toBeInTheDocument()
  })

  it('still says when the list was last good after a failed sync', () => {
    // The failure used to replace that line, hiding the one fact that
    // helps: whether the words on this machine are yesterday's or last
    // season's.
    mount(counts, { progress: progress({ phase: 'failed' }) })

    expect(screen.getByText(/Could not finish/)).toBeInTheDocument()
    expect(screen.getByText(/Last synced/)).toBeInTheDocument()
  })
})

describe('the card while a sync is running', () => {
  it('stops claiming the machine is ready to run a session', () => {
    // A card reading "Ready to run a session" beside a bar four per cent
    // along is telling an examiner something false at the moment they are
    // deciding whether to start.
    mount(counts, { progress: progress(), syncing: true })

    expect(screen.queryByText('Ready to run a session')).not.toBeInTheDocument()
    expect(screen.getByText('Getting the words ready')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Set up a session/ })).not.toBeInTheDocument()
    expect(screen.getByText(/as soon as the sync finishes/)).toBeInTheDocument()
  })

  it('counts what has arrived against what is coming', () => {
    mount(counts, { progress: progress({ words: 547 }), syncing: true })

    expect(screen.getByText('547')).toBeInTheDocument()
    expect(screen.getByText(/of 13,955/)).toBeInTheDocument()
    expect(screen.getByText('428')).toBeInTheDocument()
  })

  it('reports a real percentage once the portal has given a total', () => {
    mount(counts, { progress: progress({ words: 50, wordsTotal: 200 }), syncing: true })

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  })

  it('claims no percentage at all before the portal has given a total', () => {
    // A bar that fills to ninety per cent and stops there has told the
    // examiner something untrue, and the next thing they do is quit.
    mount(counts, { progress: progress({ words: 80, wordsTotal: 0 }), syncing: true })

    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow')
  })

  it('goes back to the ready card once the sync is over', () => {
    mount(counts, { progress: progress({ phase: 'done' }) })

    expect(screen.getByText('Ready to run a session')).toBeInTheDocument()
    expect(screen.queryByText('Getting the words ready')).not.toBeInTheDocument()
  })
})

describe('the time left', () => {
  it('says nothing until there is enough to go on', () => {
    // A guess made from four seconds of data is not an estimate, it is a
    // number that will be wrong and then change.
    expect(remainingTime(10, 1000, 4000)).toBeNull()
    expect(remainingTime(0, 1000, 60_000)).toBeNull()
    expect(remainingTime(10, 0, 60_000)).toBeNull()
  })

  it('rounds to whole minutes an examiner can act on', () => {
    // 100 of 1000 in 60s -> 900 left at 0.6s each -> 9 minutes.
    expect(remainingTime(100, 1000, 60_000)).toBe('About 9 minutes')
  })

  it('does not count down the last minute', () => {
    expect(remainingTime(990, 1000, 60_000)).toBe('Less than a minute')
  })

  it('says nothing once there is nothing left', () => {
    expect(remainingTime(1000, 1000, 60_000)).toBeNull()
  })
})
