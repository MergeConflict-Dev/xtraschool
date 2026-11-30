import type { WordCountsOut, WordOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { SpellBee, exportHref } from '../screens/SpellBee'
import { anApiError, renderApp, signedInAs } from '../test-utils'
import { RECORDING, spokenText } from './useSpeak'

function aWord(overrides: Partial<WordOut> = {}): WordOut {
  return {
    id: 'w-1',
    word: 'atlas',
    meaning: 'a book of maps',
    level: 1,
    scope: 'state',
    has_audio: false,
    audio_url: null,
    audio_hash: null,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
    version: 7,
    ...overrides,
  }
}

function listReturns(words: WordOut[], total = words.length) {
  return vi
    .spyOn(api.spellbee, 'listWords')
    .mockResolvedValue({ data: words, meta: { total, has_more: false, next_cursor: null } })
}

function statsReturns(counts: Partial<WordCountsOut> = {}) {
  return vi.spyOn(api.spellbee, 'wordStats').mockResolvedValue({
    data: { total: 0, level_1: 0, level_2: 0, classes: 0, ...counts },
    meta: { request_id: null },
  })
}

function audioProgressReturns(spoken = 0, speakable = 0) {
  return vi.spyOn(api.spellbee, 'audioProgress').mockResolvedValue({
    data: {
      spoken,
      speakable,
      pending: speakable - spoken,
      never_played: 0,
      done: spoken >= speakable,
    },
    meta: { request_id: null },
  })
}

function renderSpellBee(route = '/spell-bee') {
  signedInAs()
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/spell-bee" element={<SpellBee />} />
      </Route>
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
    </Routes>,
    { route },
  )
}

beforeEach(() => {
  // Every render of this screen asks for it, and left unmocked each test
  // reaches for the network. Nothing to speak by default, so the banner
  // stays out of the way of tests that are about something else.
  audioProgressReturns()
  // jsdom has no speech synthesis. The screen has to render without it --
  // and say so -- rather than throwing, which is also what an older browser
  // or a locked-down machine looks like.
  vi.stubGlobal('speechSynthesis', undefined)
})

/**
 * The filter bar's Level, not the add form's.
 *
 * Both are selects labelled "Level", so the query has to say which card it
 * means; the search box is the one control only the filter bar has.
 */
function levelFilter(): HTMLElement {
  const bar = screen.getByLabelText(/search/i).closest('.es-card') as HTMLElement
  return within(bar).getByLabelText(/^level$/i)
}

describe('the word list', () => {
  it('shows a word’s pronunciation beside it', async () => {
    // The national first round shows the transcription instead of playing
    // the word, so it is the only thing on that row an organiser can check
    // the round against. A row that showed everything but that would be a
    // row they have to open to review.
    listReturns([aWord({ word: 'abacus', phonetic: 'ˈæb.ə.kəs' })], 1)
    renderSpellBee()

    expect(await screen.findByText('ˈæb.ə.kəs')).toBeInTheDocument()
  })

  it('leaves the row alone when there is no pronunciation', async () => {
    // Most words have none. An empty pair of slashes on every row would be
    // noise on several thousand rows to serve a few hundred.
    listReturns([aWord()], 1)
    const { container } = renderSpellBee()

    await screen.findByText('atlas')
    expect(container.querySelector('.es-wordCell__phonetic')).toBeNull()
  })

  it('shows the words, and the count on the card', async () => {
    // The count used to be a sentence under the title. It lives on the
    // cards now, which carry it per level and per class and follow the
    // filters; repeating it in the lede would be one number twice.
    listReturns([aWord(), aWord({ id: 'w-2', word: 'borrow', meaning: 'to take' })], 2)
    statsReturns({ total: 2, level_1: 1, level_2: 1, classes: 1 })
    renderSpellBee()

    expect(await screen.findByText('atlas')).toBeInTheDocument()
    expect(screen.getByText('borrow')).toBeInTheDocument()

    const cards = screen.getByRole('group', { name: /word counts/i })
    expect(await within(cards).findByText('2')).toBeInTheDocument()
  })

  it('asks for 20 a page, which is what the acceptance says', async () => {
    const list = listReturns([aWord()])
    renderSpellBee()

    await screen.findByText('atlas')
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20 }))
  })

  it('flags a level 2 word with no meaning, because it cannot be run', async () => {
    listReturns([aWord({ level: 2, meaning: null })])
    renderSpellBee()

    expect(await screen.findByText(/needs a meaning/i)).toBeInTheDocument()
  })

  it('says the list is empty differently when a filter is hiding it', async () => {
    listReturns([], 0)
    renderSpellBee('/spell-bee?q=zzz')

    expect(await screen.findByText(/no words match these filters/i)).toBeInTheDocument()
  })

  it('offers to add one when the list is genuinely empty', async () => {
    listReturns([], 0)
    renderSpellBee()

    expect(await screen.findByText(/no words yet/i)).toBeInTheDocument()
  })

  it('offers a retry rather than an empty table when the call fails', async () => {
    vi.spyOn(api.spellbee, 'listWords').mockRejectedValue(anApiError('internal_error', 500))
    renderSpellBee()

    // The server's own `detail` wins over anything invented here: it is
    // written for a person and may say something specific about why.
    expect(await screen.findByRole('alert')).toHaveTextContent(/stub: internal_error/)
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })
})

describe('the cards above the table', () => {
  it('shows the totals, split by level, and how many classes they span', async () => {
    listReturns([aWord()])
    statsReturns({ total: 760, level_1: 228, level_2: 532, classes: 2 })
    renderSpellBee()

    const cards = await screen.findByRole('group', { name: /word counts/i })
    expect(await within(cards).findByText('760')).toBeInTheDocument()
    expect(within(cards).getByText('228')).toBeInTheDocument()
    expect(within(cards).getByText('532')).toBeInTheDocument()
    expect(within(cards).getByText('2')).toBeInTheDocument()
    expect(within(cards).getByText('Classes')).toBeInTheDocument()
  })

  it('counts with the same filters the table is showing', async () => {
    // The whole point of the cards: they describe the filtered set, not
    // the whole list. Counting the page would only ever reach 20.
    listReturns([aWord()])
    const stats = statsReturns()
    renderSpellBee('/spell-bee?level=2&class_number=3')

    await screen.findByText('atlas')
    await waitFor(() =>
      expect(stats).toHaveBeenCalledWith(expect.objectContaining({ level: 2, classNumber: 3 })),
    )
  })

  it('re-counts when a filter changes', async () => {
    listReturns([aWord()])
    const stats = statsReturns({ total: 760 })
    renderSpellBee()
    const user = userEvent.setup()

    await screen.findByText('atlas')
    await user.selectOptions(levelFilter(), '2')

    await waitFor(() => expect(stats).toHaveBeenCalledWith(expect.objectContaining({ level: 2 })))
  })

  it('says Class, not Classes, when the filter leaves one', async () => {
    listReturns([aWord()])
    statsReturns({ total: 383, classes: 1 })
    renderSpellBee('/spell-bee?class_number=1')

    const cards = await screen.findByRole('group', { name: /word counts/i })
    expect(await within(cards).findByText('Class')).toBeInTheDocument()
  })

  it('shows a dash rather than a zero before the first count arrives', async () => {
    // Zero is a fact about the list -- "nothing matches" -- and stating it
    // before anything has been counted states it wrongly.
    listReturns([aWord()])
    vi.spyOn(api.spellbee, 'wordStats').mockReturnValue(new Promise(() => {}) as never)
    renderSpellBee()

    const cards = await screen.findByRole('group', { name: /word counts/i })
    expect(within(cards).getAllByText('\u2014')).toHaveLength(4)
  })
})

describe('filters in the URL', () => {
  it('reads the filters out of the query string', async () => {
    const list = listReturns([aWord()])
    renderSpellBee('/spell-bee?q=atl&level=2&scope=state&sort=-created_at')

    await screen.findByText('atlas')
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'atl', level: 2, scope: 'state', sort: '-created_at' }),
    )
  })

  it('ignores a scope that is not one of the three', async () => {
    const list = listReturns([aWord()])
    renderSpellBee('/spell-bee?scope=nonsense')

    await screen.findByText('atlas')
    expect(list).toHaveBeenCalledWith(expect.not.objectContaining({ scope: 'nonsense' }))
  })

  it('reads a page straight from the URL, which a cursor could not do', async () => {
    const list = listReturns([aWord()], 100)
    renderSpellBee('/spell-bee?page=4')

    await screen.findByText('atlas')
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 4 }))
  })

  it('goes back to page 1 when a filter changes', async () => {
    const list = listReturns([aWord()], 100)
    renderSpellBee('/spell-bee?page=4')
    const user = userEvent.setup()

    await screen.findByText('atlas')
    await user.selectOptions(levelFilter(), '2')

    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, level: 2 })),
    )
  })

  it('debounces the search rather than calling on every keystroke', async () => {
    const list = listReturns([aWord()], 1)
    renderSpellBee()
    const user = userEvent.setup()

    await screen.findByText('atlas')
    list.mockClear()

    await user.type(screen.getByLabelText(/search/i), 'atl')

    // Three keystrokes, and the query has not moved yet.
    expect(list).not.toHaveBeenCalled()
    await waitFor(() => expect(list).toHaveBeenCalledWith(expect.objectContaining({ q: 'atl' })))
    expect(list).toHaveBeenCalledTimes(1)
  })
})

describe('the pager', () => {
  it('appears only when there is more than one page', async () => {
    listReturns([aWord()], 12)
    renderSpellBee()

    await screen.findByText('atlas')
    expect(screen.queryByRole('navigation', { name: /pagination/i })).not.toBeInTheDocument()
  })

  it('shows when the list is longer than a page', async () => {
    listReturns([aWord()], 64)
    renderSpellBee()

    await screen.findByText('atlas')
    expect(await screen.findByText(/showing/i)).toBeInTheDocument()
  })
})

describe('adding a word', () => {
  it('refuses a level 2 word with no meaning before calling the API', async () => {
    listReturns([])
    const create = vi.spyOn(api.spellbee, 'createWord')
    renderSpellBee()
    const user = userEvent.setup()

    const form = (await screen.findByText('Add a word')).closest('.es-card') as HTMLElement
    await user.type(within(form).getByLabelText(/^word$/i), 'cadence')
    await user.selectOptions(within(form).getByLabelText(/^level$/i), '2')
    await user.click(within(form).getByRole('button', { name: /add word/i }))

    expect(await screen.findByText(/read out with its meaning/i)).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })

  it('explains a duplicate instead of showing the raw conflict', async () => {
    listReturns([])
    vi.spyOn(api.spellbee, 'createWord').mockRejectedValue(anApiError('conflict', 409))
    renderSpellBee()
    const user = userEvent.setup()

    const form = (await screen.findByText('Add a word')).closest('.es-card') as HTMLElement
    await user.type(within(form).getByLabelText(/^word$/i), 'atlas')
    await user.click(within(form).getByRole('button', { name: /add word/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/already on the list/i)
  })

  it('sends a blank meaning as null rather than an empty string', async () => {
    listReturns([])
    const create = vi
      .spyOn(api.spellbee, 'createWord')
      .mockResolvedValue({ data: aWord(), meta: {} })
    renderSpellBee()
    const user = userEvent.setup()

    const form = (await screen.findByText('Add a word')).closest('.es-card') as HTMLElement
    await user.type(within(form).getByLabelText(/^word$/i), 'cadence')
    await user.click(within(form).getByRole('button', { name: /add word/i }))

    // Read the call rather than matching it: `expect.objectContaining`
    // returns `any`, and nesting one inside an object literal is the one
    // shape the type-aware lint rules object to.
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0]?.[0].requestBody.meaning).toBeNull()
  })
})

describe('removing a word', () => {
  it('asks first, and says what will happen', async () => {
    listReturns([aWord()])
    const remove = vi.spyOn(api.spellbee, 'deleteWord')
    renderSpellBee()
    const user = userEvent.setup()

    await screen.findByText('atlas')
    await user.click(screen.getByRole('button', { name: /remove/i }))

    expect(await screen.findByText(/next sync/i)).toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes once confirmed', async () => {
    listReturns([aWord()])
    const remove = vi
      .spyOn(api.spellbee, 'deleteWord')
      .mockResolvedValue({ data: aWord(), meta: {} })
    renderSpellBee()
    const user = userEvent.setup()

    await screen.findByText('atlas')
    await user.click(screen.getByRole('button', { name: /^remove atlas$/i }))
    // Scoped to the dialog: the row's icon button names the word too, so
    // an unscoped query now matches both.
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: /remove/i }))

    await waitFor(() => expect(remove).toHaveBeenCalledWith({ wordId: 'w-1' }))
  })
})

describe('editing a word', () => {
  it('sends only what changed', async () => {
    listReturns([aWord()])
    const update = vi
      .spyOn(api.spellbee, 'updateWord')
      .mockResolvedValue({ data: aWord(), meta: {} })
    renderSpellBee()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /edit/i }))

    const drawer = await screen.findByRole('dialog')
    const meaning = within(drawer).getByLabelText(/meaning/i)
    await user.clear(meaning)
    await user.type(meaning, 'a collection of maps')
    await user.click(within(drawer).getByRole('button', { name: /save changes/i }))

    // Not the word, the level or the scope: the patch forbids unknown fields
    // and the version trigger bumps on any update, which would tell every
    // examiner to re-download a word nobody touched.
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        wordId: 'w-1',
        requestBody: { meaning: 'a collection of maps' },
      }),
    )
  })
})

describe('export', () => {
  it('carries the filters, so what downloads is what is on screen', () => {
    expect(
      exportHref({
        q: 'atl',
        level: 2,
        classNumber: 4,
        scope: 'state',
        sort: 'word',
        page: 3,
      }),
    ).toBe('/api/words/export?q=atl&level=2&class_number=4&scope=state')
  })

  it('has no query string when nothing is filtered', () => {
    expect(
      exportHref({ q: '', level: null, classNumber: null, scope: null, sort: 'word', page: 1 }),
    ).toBe('/api/words/export')
  })

  it('leaves the page out: an export is the whole filtered list', () => {
    expect(
      exportHref({ q: '', level: null, classNumber: null, scope: null, sort: 'word', page: 9 }),
    ).not.toContain('page')
  })
})

describe('what gets spoken', () => {
  it('is just the word by default', () => {
    expect(spokenText('atlas', 'a book of maps', false)).toBe('atlas')
  })

  it('adds the meaning after a pause when asked', () => {
    // Without the full stop a synthesiser runs the two together and the
    // listener cannot tell where the word ends.
    expect(spokenText('atlas', 'a book of maps', true)).toBe('atlas. a book of maps')
  })

  it('does not trail off when the word has no meaning', () => {
    expect(spokenText('cat', null, true)).toBe('cat')
  })
})

describe('the voice control', () => {
  // speechSynthesis is stubbed away for this whole file, which is also the
  // case these tests care about: a browser with no synthesiser can still
  // play every word that has a recording.

  it('offers the recording, and offers it first', async () => {
    listReturns([aWord()])
    renderSpellBee()

    const voice = await screen.findByRole('combobox', { name: /voice/i })
    const options = within(voice).getAllByRole('option')

    expect(options[0]).toHaveTextContent('Recording (Indian)')
    expect(voice).toHaveValue(RECORDING)
  })

  it('says what a browser without a synthesiser can still do', async () => {
    listReturns([aWord()])
    renderSpellBee()

    // Not "cannot read words aloud" full stop, which was true only while
    // the synthesiser was the only thing that ever spoke.
    expect(await screen.findByText(/only recorded words will play/i)).toBeInTheDocument()
  })

  it('leaves play usable on a recorded word with no synthesiser', async () => {
    listReturns([aWord({ has_audio: true, audio_url: 'https://words/atlas.mp3' })])
    renderSpellBee()

    expect(await screen.findByRole('button', { name: 'Play atlas' })).toBeEnabled()
  })

  it('disables play where nothing at all could sound', async () => {
    listReturns([aWord({ has_audio: false, audio_url: null })])
    renderSpellBee()

    expect(await screen.findByRole('button', { name: 'Play atlas' })).toBeDisabled()
  })
})

describe('the audio progress line', () => {
  it('appears on the screen while words are still being spoken', async () => {
    listReturns([aWord()])
    statsReturns({ total: 1, level_1: 1 })
    audioProgressReturns(50, 450)
    renderSpellBee()

    // The wiring, not the component -- that has its own file. What this
    // catches is the banner being built and never mounted.
    expect(await screen.findByText(/generating indian audio/i)).toBeInTheDocument()
    expect(screen.getByText('50 of 450 words')).toBeInTheDocument()
  })
})
