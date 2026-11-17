// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import { Toaster } from '@extraschool/ui'

import type { PoolCounts } from '../../shared/exam'
import type { ExaminerApi } from '../../shared/ipc'
import type { WordPage, WordRow } from '../../shared/words'
import { WordList } from './WordList'

/**
 * The word list screen (EX-006).
 *
 * The things worth testing here are the ones that go wrong quietly. A search
 * that fires per keystroke is a request storm nobody sees locally. A slow
 * response that lands after a newer one leaves the table showing results for
 * a term the box no longer contains. And a filter change that keeps the page
 * number shows an empty table that reads as "no matches".
 */

function row(overrides: Partial<WordRow> = {}): WordRow {
  return {
    id: 'w-1',
    word: 'atlas',
    meaning: 'A book of maps.',
    phonetic: null,
    level: 1,
    classNumber: 3,
    scope: 'both',
    version: 3,
    hasAudio: false,
    cached: false,
    ...overrides,
  }
}

const syncStub = () => ({
  state: null,
  progress: null,
  syncing: false,
  run: vi.fn(() => Promise.resolve(undefined)),
  refresh: vi.fn(),
})

const newWordsStub = () => ({ pending: 0, refresh: vi.fn() })

function page(overrides: Partial<WordPage> = {}): WordPage {
  return { rows: [row()], total: 1, page: 1, pageSize: 15, ...overrides }
}

const counts: PoolCounts = {
  national: { 1: 14, 2: 18 },
  state: { 1: 18, 2: 11 },
  all: { 1: 22, 2: 21 },
}

const examiner = {
  listWords: vi.fn(),
  getSyncState: vi.fn(),
  syncNow: vi.fn(),
  onSyncProgress: vi.fn(),
  getPoolCounts: vi.fn(),
  checkForUpdates: vi.fn(),
} as unknown as ExaminerApi

beforeEach(() => {
  vi.useRealTimers()
  vi.mocked(examiner.listWords).mockResolvedValue(page())
  vi.mocked(examiner.getSyncState).mockResolvedValue({
    version: 12,
    lastSyncedAt: null,
    running: false,
    last: null,
  })
  vi.mocked(examiner.syncNow).mockResolvedValue({
    ok: true,
    words: { added: 2, updated: 0, deleted: 0 },
    audio: { downloaded: 0, failed: 0 },
    pages: 1,
    at: '2026-11-11T09:00:00.000Z',
  })
  vi.mocked(examiner.onSyncProgress).mockReturnValue(() => {})
  vi.mocked(examiner.checkForUpdates).mockResolvedValue({ hasUpdates: false, pending: 0 })
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

function mount(onSetUp = vi.fn(), onSynced = vi.fn()) {
  // The Toaster goes up with it: the screen reports a sync through a toast,
  // and without somewhere for it to render the message simply never exists.
  render(
    <>
      <WordList
        sync={syncStub()}
        newWords={newWordsStub()}
        counts={counts}
        onSetUpSession={onSetUp}
        onSynced={onSynced}
      />
      <Toaster />
    </>,
  )
  return { onSetUp, onSynced }
}

describe('WordList', () => {
  it('asks for the first page on mount', async () => {
    mount()
    await waitFor(() => {
      expect(examiner.listWords).toHaveBeenCalledWith({
        q: '',
        level: 'all',
        scope: 'all',
        page: 1,
      })
    })
  })

  it('shows the words it was given', async () => {
    mount()
    expect(await screen.findByText('atlas')).toBeInTheDocument()
    expect(screen.getByText('A book of maps.')).toBeInTheDocument()
  })

  it('shows a pronunciation where there is one', async () => {
    // For the national first round this is the only thing on the row that
    // says the word is ready: nothing is played, so there is no recording
    // to cache and no meaning to read out.
    vi.mocked(examiner.listWords).mockResolvedValue(
      page({ rows: [row({ word: 'abacus', phonetic: 'ˈæb.ə.kəs' })] }),
    )
    mount()
    expect(await screen.findByText('ˈæb.ə.kəs')).toBeInTheDocument()
  })

  it('shows the four counts', async () => {
    mount()
    // 22 + 21 on this computer, then each level, then the national pool.
    expect(await screen.findByText('43')).toBeInTheDocument()
    expect(screen.getByText('22')).toBeInTheDocument()
    expect(screen.getByText('21')).toBeInTheDocument()
    expect(screen.getByText('32')).toBeInTheDocument()
  })

  describe('searching', () => {
    it('does not ask per keystroke', async () => {
      // Real timers: userEvent and vitest's fake ones deadlock on this
      // component, and a 300 ms wait costs less than the machinery to avoid
      // it while testing what actually ships.
      const user = userEvent.setup()
      mount()
      await waitFor(() => expect(examiner.listWords).toHaveBeenCalled())
      vi.mocked(examiner.listWords).mockClear()

      await user.type(screen.getByLabelText('Search words'), 'atlas')
      // Five characters typed, and nothing asked for yet.
      expect(examiner.listWords).not.toHaveBeenCalled()

      await waitFor(
        () => {
          expect(examiner.listWords).toHaveBeenCalledTimes(1)
        },
        { timeout: 1500 },
      )
      expect(examiner.listWords).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'atlas' }))
    })

    it('ignores a slow answer that a newer one has overtaken', async () => {
      // Without this, typing quickly leaves the table showing results for a
      // term the box no longer contains.
      let resolveFirst: (value: WordPage) => void = () => {}
      vi.mocked(examiner.listWords)
        .mockImplementationOnce(() => new Promise<WordPage>((r) => (resolveFirst = r)))
        .mockResolvedValue(page({ rows: [row({ id: 'w-2', word: 'bicycle' })] }))

      const user = userEvent.setup()
      mount()
      await user.type(screen.getByLabelText('Search words'), 'b')
      expect(await screen.findByText('bicycle')).toBeInTheDocument()

      // The first request finally answers, with the old term's results.
      resolveFirst(page({ rows: [row({ word: 'stale' })] }))
      await new Promise((r) => setTimeout(r, 10))
      expect(screen.queryByText('stale')).not.toBeInTheDocument()
      expect(screen.getByText('bicycle')).toBeInTheDocument()
    })

    it('says so when a search matches nothing', async () => {
      vi.mocked(examiner.listWords).mockResolvedValue(page({ rows: [], total: 0 }))
      const user = userEvent.setup()
      mount()
      await user.type(screen.getByLabelText('Search words'), 'zzz')
      expect(await screen.findByText(/No words match those filters/)).toBeInTheDocument()
    })

    it('says something different when there are no words at all', async () => {
      // "No matches" on an unsynced machine sends somebody looking for a
      // search problem they do not have.
      vi.mocked(examiner.listWords).mockResolvedValue(page({ rows: [], total: 0 }))
      mount()
      expect(await screen.findByText(/Press Sync words/)).toBeInTheDocument()
    })
  })

  describe('filtering', () => {
    it('asks again with the level', async () => {
      const user = userEvent.setup()
      mount()
      await waitFor(() => expect(examiner.listWords).toHaveBeenCalled())

      await user.selectOptions(screen.getByLabelText('Level'), '2')
      await waitFor(() => {
        expect(examiner.listWords).toHaveBeenLastCalledWith(expect.objectContaining({ level: 2 }))
      })
    })

    it('asks again with the scope', async () => {
      const user = userEvent.setup()
      mount()
      await waitFor(() => expect(examiner.listWords).toHaveBeenCalled())

      await user.selectOptions(screen.getByLabelText('Scope'), 'national')
      await waitFor(() => {
        expect(examiner.listWords).toHaveBeenLastCalledWith(
          expect.objectContaining({ scope: 'national' }),
        )
      })
    })

    it('goes back to page one when a filter changes', async () => {
      // Staying on page four of a list that now has two is how a filter
      // comes back empty for something that has plenty.
      //
      // The mock echoes the page it was asked for, which is what main does:
      // it clamps and returns what it actually served.
      vi.mocked(examiner.listWords).mockImplementation((query) =>
        Promise.resolve(page({ total: 40, page: query.page })),
      )
      const user = userEvent.setup()
      mount()
      await waitFor(() => expect(examiner.listWords).toHaveBeenCalled())

      await user.selectOptions(screen.getByLabelText('Level'), '1')
      await waitFor(() => {
        expect(examiner.listWords).toHaveBeenLastCalledWith(
          expect.objectContaining({ page: 1, level: 1 }),
        )
      })
    })
  })

  describe('audio', () => {
    it('says when a recording has not been downloaded', async () => {
      vi.mocked(examiner.listWords).mockResolvedValue(
        page({ rows: [row({ hasAudio: true, cached: false })] }),
      )
      mount()
      expect(await screen.findByText('Not downloaded')).toBeInTheDocument()
    })

    it('says when one is ready', async () => {
      vi.mocked(examiner.listWords).mockResolvedValue(
        page({ rows: [row({ hasAudio: true, cached: true })] }),
      )
      mount()
      expect(await screen.findByText('Ready')).toBeInTheDocument()
    })

    it('does not blame the machine for audio the portal has not made', async () => {
      mount()
      expect(await screen.findByText('Not recorded')).toBeInTheDocument()
    })
  })

  describe('a Level 2 word with no meaning', () => {
    it('is called out, because it cannot be run', async () => {
      vi.mocked(examiner.listWords).mockResolvedValue(
        page({ rows: [row({ level: 2, meaning: null })] }),
      )
      mount()
      expect(await screen.findByText('Needed for Level 2')).toBeInTheDocument()
    })
  })

  // The sync moved to the top bar with `useSync`, and its tests went with
  // it to hooks/useSync.test.tsx. What stays here is the table.

  describe('moving on', () => {
    it('offers the session setup', async () => {
      const user = userEvent.setup()
      const { onSetUp } = mount()
      await user.click(await screen.findByRole('button', { name: /Set up a session/ }))
      expect(onSetUp).toHaveBeenCalledOnce()
    })

    it('does not offer it with no words on the machine', () => {
      // There is nothing to draw from, and a setup screen that cannot start
      // is a dead end with a button on it.
      render(
        <WordList
          sync={syncStub()}
          newWords={newWordsStub()}
          counts={{ national: { 1: 0, 2: 0 }, state: { 1: 0, 2: 0 }, all: { 1: 0, 2: 0 } }}
          onSetUpSession={vi.fn()}
        />,
      )
      expect(screen.getByRole('button', { name: /Set up a session/ })).toBeDisabled()
    })
  })
})
