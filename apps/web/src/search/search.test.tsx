import type { SearchOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { Shell } from '../components/Shell'
import { aUser, renderApp, signedInAs } from '../test-utils'

const META = { request_id: 'r-1' }

const none = { rows: [], more: false }

const FOUND: SearchOut = {
  contests: {
    rows: [
      {
        id: 'e-1',
        name: 'Drawing 2026',
        year: 2026,
        module: 'drawing',
        status: 'open',
        theme: 'My Village',
      },
    ],
    more: false,
  },
  students: {
    rows: [
      student('s-1', 'NILA S', 'ADW1002', 'marked', 'en-2'),
      student('s-2', 'NILA R', 'ADW1009', 'checked', 'en-9'),
      student('s-3', 'NILAMBARI K', 'ADW1010', 'sheets_in', 'en-10'),
      student('s-4', 'NILAVAN P', 'ADW1011', 'no_sheets', null),
    ],
    more: true,
  },
  schools: {
    rows: [
      {
        school: 'NILGIRI PUBLIC SCHOOL',
        state: 'TAMIL NADU',
        students: 42,
        evaluation_id: 'e-1',
        contest: 'Drawing 2026',
        year: 2026,
      },
    ],
    more: false,
  },
  words: none,
}

function student(
  id: string,
  name: string,
  reg_no: string,
  progress: 'no_sheets' | 'sheets_in' | 'marked' | 'checked',
  entry_id: string | null,
) {
  return {
    id,
    name,
    reg_no,
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    evaluation_id: 'e-1',
    contest: 'Drawing 2026',
    module: 'drawing',
    year: 2026,
    entry_id,
    progress,
  }
}

function Where() {
  const location = useLocation()
  return <p data-testid="where">{location.pathname + location.search}</p>
}

function renderShell() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
  })
  signedInAs(aUser())
  const search = vi.spyOn(api.search, 'search').mockResolvedValue({ data: FOUND, meta: META })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route path="*" element={<Where />} />
        </Route>
      </Route>
    </Routes>,
    { route: '/modules' },
  )
  return { search, user: userEvent.setup() }
}

async function openPalette(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /search/i }))
  return screen.findByRole('dialog', { name: 'Search' })
}

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia')
})

describe('global search (PT-035)', () => {
  it('opens from the header, and from Ctrl K anywhere', async () => {
    const { user } = renderShell()
    const dialog = await openPalette(user)
    expect(within(dialog).getByRole('combobox')).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await user.keyboard('{Control>}k{/Control}')
    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeVisible()
  })

  it('asks for nothing until two characters are typed', async () => {
    const { user, search } = renderShell()
    const dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'n')
    expect(within(dialog).getByRole('status')).toHaveTextContent(/type a name/i)
    await new Promise((r) => setTimeout(r, 300))
    expect(search).not.toHaveBeenCalled()
  })

  it('shows each group under its heading, and says when there are more', async () => {
    const { user, search } = renderShell()
    const dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'nil')

    const students = await within(dialog).findByRole('group', { name: 'Students' })
    expect(search).toHaveBeenLastCalledWith({ q: 'nil' })
    expect(within(students).getAllByRole('option')).toHaveLength(4)
    expect(students).toHaveTextContent(/more students match/i)
    expect(within(dialog).getByRole('group', { name: 'Contests' })).toHaveTextContent(
      'Drawing 2026Drawing · 2026 · “My Village”',
    )
    expect(within(dialog).getByRole('group', { name: 'Schools' })).toHaveTextContent(
      'TAMIL NADU · 42 students · Drawing 2026',
    )
    expect(within(dialog).queryByRole('group', { name: 'Spell Bee words' })).toBeNull()
  })

  it.each([
    ['NILA S', '/evaluations/e-1/evaluate?q=ADW1002&entry=en-2'],
    ['NILA R', '/evaluations/e-1/human-check?entry=en-9'],
    ['NILAMBARI K', '/evaluations/e-1/students?q=ADW1010'],
    ['NILAVAN P', '/evaluations/e-1/students?q=ADW1011'],
    ['NILGIRI PUBLIC SCHOOL', '/evaluations/e-1/students?school=NILGIRI%20PUBLIC%20SCHOOL'],
    ['Drawing 2026', '/evaluations/e-1'],
  ])('opens %s where its work has got to', async (name, to) => {
    const { user } = renderShell()
    const dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'nil')
    await user.click(await within(dialog).findByRole('option', { name: new RegExp(`^${name}`) }))
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(to))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('walks the results with the arrow keys and opens one with Enter', async () => {
    const { user } = renderShell()
    const dialog = await openPalette(user)
    const box = within(dialog).getByRole('combobox')
    await user.type(box, 'nil')
    const first = await within(dialog).findByRole('option', { name: /^Drawing 2026/ })
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(box).toHaveAttribute('aria-activedescendant', first.id)

    await user.keyboard('{ArrowDown}{ArrowDown}')
    const second = within(dialog).getByRole('option', { name: /^NILA R/ })
    expect(second).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}')
    expect(within(dialog).getByRole('option', { name: /^NILGIRI/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/evaluations/e-1/evaluate?q=ADW1002&entry=en-2',
      ),
    )
  })

  it('says so when nothing matches', async () => {
    const { user, search } = renderShell()
    search.mockResolvedValue({
      data: { contests: none, students: none, schools: none, words: none },
      meta: META,
    })
    const dialog = await openPalette(user)
    await user.type(within(dialog).getByRole('combobox'), 'zzz')
    expect(await within(dialog).findByText('Nothing matches that.')).toBeVisible()
  })
})
