// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import { Toaster } from '@extraschool/ui'

import type { AskedWord, SessionSummary } from '../../shared/exam'
import type { ExaminerApi } from '../../shared/ipc'
import { SessionDone, toCsv } from './SessionDone'

/**
 * The summary (EX-012).
 *
 * The session is already on disk before this screen exists -- EX-008 writes
 * each word as it is played -- so nothing here is responsible for not losing
 * it. That is what lets the upload fail quietly: the result is safe, the
 * delivery is best-effort, and an examiner with a child waiting must not be
 * watching a spinner for the portal's benefit.
 */

function word(overrides: Partial<AskedWord> = {}): AskedWord {
  return {
    seq: 1,
    wordId: 'w-1',
    word: 'atlas',
    meaning: 'A book of maps.',
    phonetic: null,
    level: 1,
    plays: 1,
    ...overrides,
  }
}

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    scope: 'state',
    classChoice: '5',
    wordsPerLevel: 10,
    startLevel: 1,
    startedAt: '2026-11-11T09:00:00.000Z',
    endedAt: '2026-11-11T09:12:00.000Z',
    durationMinutes: 12,
    asked: { 1: [word()], 2: [] },
    counts: { level1: 1, level2: 0, total: 1, replays: 0 },
    ...overrides,
  }
}

const examiner = {
  uploadSession: vi.fn(),
  getUploadState: vi.fn(),
  startSession: vi.fn(),
} as unknown as ExaminerApi

const clipboard = { writeText: vi.fn() }

beforeEach(() => {
  vi.mocked(examiner.uploadSession).mockResolvedValue({
    ok: true,
    words: { added: 0, updated: 0, deleted: 0 },
    audio: { downloaded: 0, failed: 0 },
    pages: 0,
    at: '2026-11-11T09:13:00.000Z',
  })
  vi.mocked(examiner.getUploadState).mockResolvedValue({
    uploaded: true,
    attempts: 0,
    lastError: null,
    pending: 0,
  })
  clipboard.writeText.mockResolvedValue(undefined)
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
})

function mount(data: SessionSummary = summary()) {
  const onNextStudent = vi.fn()
  const onChangeSettings = vi.fn()
  const onHome = vi.fn()
  render(
    <>
      <SessionDone
        summary={data}
        onNextStudent={onNextStudent}
        onChangeSettings={onChangeSettings}
        onHome={onHome}
      />
      <Toaster />
    </>,
  )
  return { onNextStudent, onChangeSettings, onHome }
}

describe('SessionDone', () => {
  it('shows the four counts', () => {
    mount(summary({ counts: { level1: 7, level2: 4, total: 11, replays: 3 } }))
    expect(screen.getByText('7')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()
    expect(screen.getByText('11')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('names the class the session was run for', () => {
    mount(summary({ classChoice: '9-12' }))

    // Beside the scope, which on its own does not tell two of these
    // screens apart.
    expect(screen.getByText('Classes 9-12')).toBeInTheDocument()
    expect(screen.getByText(/State Level words/)).toBeInTheDocument()
  })

  it('lists the words with their play counts', () => {
    mount(summary({ asked: { 1: [word({ word: 'atlas', plays: 3 })], 2: [] } }))
    expect(screen.getByText('atlas')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('leaves out a level with nothing in it', () => {
    mount()
    expect(screen.queryByText('Level 2')).not.toBeInTheDocument()
  })

  describe('the upload', () => {
    it('is tried once when the screen opens', async () => {
      mount()
      await waitFor(() => expect(examiner.uploadSession).toHaveBeenCalledWith('s1'))
    })

    it('says so when it worked', async () => {
      mount()
      expect(await screen.findByText('Sent')).toBeInTheDocument()
    })

    it('says the result is safe when it did not', async () => {
      // The reassurance that matters: the examiner has a child waiting and
      // needs to know they can carry on.
      vi.mocked(examiner.uploadSession).mockResolvedValue({ ok: false, reason: 'offline' })
      vi.mocked(examiner.getUploadState).mockResolvedValue({
        uploaded: false,
        attempts: 1,
        lastError: 'offline',
        pending: 0,
      })
      mount()
      expect(await screen.findByText('On this computer')).toBeInTheDocument()
      expect(screen.getByText(/saved here as it happens/)).toBeInTheDocument()
    })

    it('offers a retry only when there is something to retry', async () => {
      mount()
      await screen.findByText('Sent')
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    })

    it('retries on request', async () => {
      vi.mocked(examiner.getUploadState).mockResolvedValue({
        uploaded: false,
        attempts: 2,
        lastError: 'offline',
        pending: 0,
      })
      const user = userEvent.setup()
      mount()

      const retry = await screen.findByRole('button', { name: 'Try again' })
      vi.mocked(examiner.uploadSession).mockClear()
      await user.click(retry)
      await waitFor(() => expect(examiner.uploadSession).toHaveBeenCalledWith('s1'))
    })

    it('says how many tries it has had', async () => {
      vi.mocked(examiner.getUploadState).mockResolvedValue({
        uploaded: false,
        attempts: 3,
        lastError: 'offline',
        pending: 0,
      })
      mount()
      expect(await screen.findByText(/3 tries/)).toBeInTheDocument()
    })

    it('mentions other sessions still waiting', async () => {
      vi.mocked(examiner.getUploadState).mockResolvedValue({
        uploaded: false,
        attempts: 1,
        lastError: 'offline',
        pending: 2,
      })
      mount()
      expect(await screen.findByText(/2 earlier sessions also waiting/)).toBeInTheDocument()
    })

    it('never blocks the next student', async () => {
      // The point of the whole arrangement.
      vi.mocked(examiner.uploadSession).mockReturnValue(new Promise(() => {}))
      const user = userEvent.setup()
      const { onNextStudent } = mount()

      await user.click(screen.getByRole('button', { name: /Next student/ }))
      expect(onNextStudent).toHaveBeenCalledOnce()
    })
  })

  describe('what happens next', () => {
    it('starts the next student', async () => {
      const user = userEvent.setup()
      const { onNextStudent } = mount()
      await user.click(screen.getByRole('button', { name: /Next student/ }))
      expect(onNextStudent).toHaveBeenCalledOnce()
    })

    it('goes back to change the settings', async () => {
      const user = userEvent.setup()
      const { onChangeSettings } = mount()
      await user.click(screen.getByRole('button', { name: 'Change settings' }))
      expect(onChangeSettings).toHaveBeenCalledOnce()
    })

    it('leaves for home', async () => {
      // The one way off this screen that is not back into a session.
      // Without it an examiner who has finished for the evening can only
      // close the window, which is also where the word list and the sync
      // state are.
      const user = userEvent.setup()
      const { onHome, onNextStudent, onChangeSettings } = mount()
      await user.click(screen.getByRole('button', { name: 'Home' }))
      expect(onHome).toHaveBeenCalledOnce()
      expect(onNextStudent).not.toHaveBeenCalled()
      expect(onChangeSettings).not.toHaveBeenCalled()
    })
  })

  describe('copying the results', () => {
    it('puts a csv on the clipboard', async () => {
      const user = userEvent.setup()
      // After setup, not before: userEvent installs its own clipboard stub
      // on the window, which would otherwise replace this one.
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
      mount()
      await user.click(screen.getByRole('button', { name: 'Copy results' }))
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalled())
      expect(String(clipboard.writeText.mock.calls[0]?.[0])).toContain('atlas')
    })

    it('says so when the clipboard is refused', async () => {
      // An examiner told nothing would paste an empty cell and not know why.
      const user = userEvent.setup()
      clipboard.writeText.mockRejectedValue(new Error('denied'))
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
      mount()
      await user.click(screen.getByRole('button', { name: 'Copy results' }))
      expect(
        await screen.findAllByText(/would not let the app use the clipboard/),
      ).not.toHaveLength(0)
    })
  })
})

describe('a round that was read rather than heard', () => {
  it('shows what was on the screen', () => {
    // The transcription is the question in that round. A summary without it
    // records only the answer, and the examiner checking the sheet
    // afterwards cannot see what the child was actually given.
    render(
      <SessionDone
        summary={summary({
          asked: {
            1: [word({ word: 'abacus', phonetic: 'ˈæb.ə.kəs' })],
            2: [],
          },
        })}
        onNextStudent={vi.fn()}
        onChangeSettings={vi.fn()}
        onHome={vi.fn()}
      />,
    )
    expect(screen.getByText('ˈæb.ə.kəs')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Pronunciation' })).toBeInTheDocument()
  })

  it('leaves the column out of a round that played its words', () => {
    // Most rounds have no transcription at all, and an empty column on
    // every one of them is a column that teaches people to ignore it.
    render(
      <SessionDone
        summary={summary({ asked: { 1: [word()], 2: [] } })}
        onNextStudent={vi.fn()}
        onChangeSettings={vi.fn()}
        onHome={vi.fn()}
      />,
    )
    expect(screen.queryByRole('columnheader', { name: 'Pronunciation' })).not.toBeInTheDocument()
  })
})

describe('the csv', () => {
  it('has a header and a row per word', () => {
    const csv = toCsv(
      summary({
        asked: { 1: [word({ word: 'atlas' })], 2: [word({ seq: 2, word: 'bicycle', level: 2 })] },
      }),
    )
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('Level,Order,Word,Pronunciation,Meaning,Plays')
    expect(lines).toHaveLength(3)
  })

  it('quotes a meaning containing a comma', () => {
    // One unquoted comma shifts every column after it, and the person who
    // notices is the one reading the results.
    const csv = toCsv(
      summary({ asked: { 1: [word({ meaning: 'A book of maps, usually bound.' })], 2: [] } }),
    )
    expect(csv).toContain('"A book of maps, usually bound."')
  })

  it('escapes a quotation mark by doubling it', () => {
    const csv = toCsv(
      summary({ asked: { 1: [word({ meaning: 'They call it "the atlas".' })], 2: [] } }),
    )
    expect(csv).toContain('""the atlas""')
  })

  it('leaves an absent meaning as an empty cell', () => {
    const csv = toCsv(summary({ asked: { 1: [word({ meaning: null })], 2: [] } }))
    expect(csv.split('\r\n')[1]).toBe('1,1,atlas,,,1')
  })

  it('carries the pronunciation a reading round showed', () => {
    // In the national first round the meaning is never shown to anybody and
    // the transcription is the whole question. A sheet without it does not
    // record what the child was actually asked.
    const csv = toCsv(
      summary({
        asked: {
          1: [word({ word: 'abacus', phonetic: 'ˈæb.ə.kəs', meaning: null })],
          2: [],
        },
      }),
    )
    expect(csv.split('\r\n')[1]).toBe('1,1,abacus,ˈæb.ə.kəs,,1')
  })

  it('numbers each level from one', () => {
    const csv = toCsv(
      summary({
        asked: {
          1: [word({ seq: 1, word: 'a' }), word({ seq: 2, word: 'b' })],
          2: [word({ seq: 3, word: 'c', level: 2 })],
        },
      }),
    )
    const lines = csv.split('\r\n')
    expect(lines[1]).toContain('1,1,a')
    expect(lines[2]).toContain('1,2,b')
    expect(lines[3]).toContain('2,1,c')
  })
})
