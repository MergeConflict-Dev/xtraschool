import type { UserDetail } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { Users } from '../screens/Users'
import { anApiError, renderApp, signedInAs } from '../test-utils'
import { lastSeen, roleNames } from './UserTable'

/** The id test-utils gives the signed-in user, for the self-guard tests. */
const ME = 'a3f1c2d4-0000-4000-8000-000000000001'

function aPerson(overrides: Partial<UserDetail> = {}): UserDetail {
  return {
    id: 'u-1',
    name: 'Rohan Kumar',
    email: 'rohan@school.example',
    is_active: true,
    must_change_password: false,
    created_at: '2026-10-01T06:30:00Z',
    last_login_at: '2026-11-17T09:00:00Z',
    grants: [{ role: 'organiser', evaluation_id: null }],
    ...overrides,
  }
}

function listReturns(users: UserDetail[], total = users.length) {
  return vi
    .spyOn(api.users, 'listUsers')
    .mockResolvedValue({ data: users, meta: { total, has_more: false, next_cursor: null } })
}

function noDevices() {
  return vi.spyOn(api.users, 'listDevices').mockResolvedValue({ data: [], meta: {} })
}

/**
 * Behind RequireAuth, as it is in App.tsx. The detail panel reads the
 * signed-in session to work out whether it is looking at you, and throws
 * without one -- rendering the screen bare would be testing a state the app
 * cannot reach.
 */
function renderUsers(route = '/admin/users') {
  signedInAs()
  noDevices()
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/admin/users" element={<Users />} />
      </Route>
      <Route path="/sign-in" element={<p>sign-in screen</p>} />
    </Routes>,
    { route },
  )
}

describe('the users table', () => {
  it('shows a person, their roles and their status', async () => {
    listReturns([aPerson()])
    renderUsers()

    const row = (await screen.findByText('Rohan Kumar')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('rohan@school.example')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('Organiser')).toBeInTheDocument()
    expect(within(row as HTMLElement).getByText('Active')).toBeInTheDocument()
  })

  /**
   * An account with no grant can sign in and do nothing. That is a real
   * state -- the API allows creating one deliberately -- and an empty cell
   * would read as a rendering fault rather than as the fact it is.
   */
  it('says so when somebody has no roles at all', async () => {
    listReturns([aPerson({ grants: [] })])
    renderUsers()

    expect(await screen.findByText('No roles yet')).toBeInTheDocument()
  })

  it('marks a disabled account', async () => {
    listReturns([aPerson({ is_active: false })])
    renderUsers()

    const row = (await screen.findByText('Rohan Kumar')).closest('tr') as HTMLElement
    expect(within(row).getByText('Disabled')).toBeInTheDocument()
  })

  /** The client's sample, minus the boxes: there is no bulk action. */
  it('has no checkboxes beside the names', async () => {
    listReturns([aPerson(), aPerson({ id: 'u-2', name: 'Nila S' })])
    renderUsers()

    const table = (await screen.findByText('Rohan Kumar')).closest('table') as HTMLElement
    expect(within(table).queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('offers a tab for every role somebody can hold, with its count', async () => {
    listReturns([aPerson()], 3)
    renderUsers()

    // Examiners last, and not one of the four an administrator can grant.
    // The tab exists because the API used to drop examiner-only accounts
    // from this list, which left an administrator unable to see that an
    // account existed, let alone give it a portal role.
    const tabs = await screen.findAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent?.replace(/\d+$/, ''))).toEqual([
      'All',
      'Administrators',
      'Organisers',
      'Evaluators',
      'Viewers',
      'Examiners',
    ])
    await waitFor(() => expect(tabs[0]).toHaveTextContent('All3'))
  })

  it('narrows the table to examiner accounts from its tab', async () => {
    const list = listReturns([aPerson()])
    renderUsers()

    await userEvent.setup().click(await screen.findByRole('tab', { name: /Examiners/ }))
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(expect.objectContaining({ role: 'examiner' })),
    )
  })

  it('still offers only the four grantable roles on the form', async () => {
    // The tab list and the checkbox list are deliberately different sets.
    // Examiner is given by the desktop app's own sign-in, and a checkbox
    // here would offer an administrator a grant the portal does not make.
    renderUsers()

    await userEvent.setup().click(await screen.findByRole('button', { name: /Add someone/ }))
    expect(await screen.findByRole('checkbox', { name: /Administrator/ })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Examiner/ })).not.toBeInTheDocument()
  })

  it('narrows the table to one role from its tab', async () => {
    const list = listReturns([aPerson()])
    renderUsers()

    await userEvent.setup().click(await screen.findByRole('tab', { name: /Evaluators/ }))
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'evaluator', pageSize: 20 }),
      ),
    )
    expect(screen.getByRole('tab', { name: /Evaluators/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('disables someone from the row menu, after a confirmation', async () => {
    const disable = vi
      .spyOn(api.users, 'disableUser')
      .mockResolvedValue({ data: aPerson(), meta: {} })
    listReturns([aPerson()])
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Actions for Rohan Kumar' }))
    await user.click(screen.getByRole('menuitem', { name: 'Disable' }))
    // The menu is not the row: choosing from it must not open the panel.
    expect(screen.queryByRole('heading', { name: 'Details' })).toBeNull()

    const dialog = await screen.findByRole('alertdialog')
    expect(disable).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(disable).toHaveBeenCalledWith({ userId: 'u-1' }))
  })

  it('offers only Edit on your own row', async () => {
    listReturns([aPerson({ id: ME, name: 'Asha Venkatesh' })])
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Actions for Asha Venkatesh' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Edit details and roles',
    ])
  })

  /**
   * The two empty states are different facts. "No accounts yet" while a
   * filter is hiding people sends an administrator off to create a second
   * account for somebody who already has one.
   */
  it('distinguishes nobody-yet from nobody-matching', async () => {
    listReturns([])
    const { unmount } = renderUsers()
    expect(await screen.findByText(/No accounts yet/)).toBeInTheDocument()
    unmount()

    listReturns([])
    renderUsers('/admin/users?role=viewer')
    expect(await screen.findByText(/Nobody matches these filters/)).toBeInTheDocument()
  })

  it('carries the filters into the query', async () => {
    const list = listReturns([])
    renderUsers('/admin/users?q=asha&role=organiser&status=disabled')

    await screen.findByText(/Nobody matches/)
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'asha', role: 'organiser', isActive: false }),
    )
  })

  it('asks for numbered pages, which a cursor cannot give it', async () => {
    const list = listReturns([])
    renderUsers('/admin/users?page=3')

    await screen.findByText(/No accounts yet/)
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 3, includeTotal: true }))
  })

  it("prefers the API's own sentence over a generic one, and offers a retry", async () => {
    vi.spyOn(api.users, 'listUsers').mockRejectedValue(anApiError('internal_error', 500))
    renderUsers()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('stub: internal_error')
    expect(within(alert).getByRole('button', { name: /try again/i })).toBeInTheDocument()
  })
})

describe('adding someone', () => {
  it('sends the name, the address and the roles ticked', async () => {
    listReturns([])
    const create = vi
      .spyOn(api.users, 'createUser')
      .mockResolvedValue({ data: aPerson(), meta: {} })
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /add someone/i }))
    await user.type(screen.getByLabelText('Name'), 'Asha Venkatesh')
    await user.type(screen.getByLabelText('Email'), 'asha@school.example')
    await user.click(screen.getByRole('checkbox', { name: /Evaluator/ }))
    await user.click(screen.getByRole('button', { name: /send invitation/i }))

    expect(create).toHaveBeenCalledWith({
      requestBody: {
        name: 'Asha Venkatesh',
        email: 'asha@school.example',
        grants: [{ role: 'evaluator' }],
      },
    })
  })

  /**
   * No password field, and the drawer has to say why -- an administrator
   * expecting to be handed one will otherwise go hunting for it.
   */
  it('explains that the password is not ours to set', async () => {
    listReturns([])
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /add someone/i }))

    expect(screen.getByText(/choose their own password from a link/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/password/i)).toBeNull()
  })

  it("shows the API's message when the address already has an account", async () => {
    listReturns([])
    vi.spyOn(api.users, 'createUser').mockRejectedValue(anApiError('conflict', 409))
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /add someone/i }))
    await user.type(screen.getByLabelText('Name'), 'Asha')
    await user.type(screen.getByLabelText('Email'), 'asha@school.example')
    await user.click(screen.getByRole('button', { name: /send invitation/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent('stub: conflict')
  })

  it('refuses an address that is not one, before asking the server', async () => {
    listReturns([])
    const create = vi.spyOn(api.users, 'createUser')
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /add someone/i }))
    await user.type(screen.getByLabelText('Name'), 'Asha')
    await user.type(screen.getByLabelText('Email'), 'not-an-address')
    await user.click(screen.getByRole('button', { name: /send invitation/i }))

    expect(await screen.findByText('Type a working email address.')).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })
})

describe('one person', () => {
  async function openPanel(person: UserDetail = aPerson()) {
    listReturns([person])
    renderUsers()
    const user = userEvent.setup()
    await user.click(await screen.findByText(person.name))
    return user
  }

  it('opens when the row is clicked', async () => {
    await openPanel()
    expect(await screen.findByRole('heading', { name: 'Details' })).toBeInTheDocument()
  })

  it('removes only after a confirmation', async () => {
    const remove = vi
      .spyOn(api.users, 'deleteUser')
      .mockResolvedValue({ data: aPerson(), meta: {} })
    const user = await openPanel()

    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(remove).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(/Remove Rohan Kumar\?/)
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(remove).toHaveBeenCalledWith({ userId: 'u-1' })
  })

  it('offers Enable rather than Disable for an account already disabled', async () => {
    await openPanel(aPerson({ is_active: false }))

    expect(await screen.findByRole('button', { name: 'Enable' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeNull()
  })

  /**
   * PUT replaces the whole set, so a save that only sent the checkboxes
   * would silently revoke every role held on an individual evaluation --
   * the exact failure the API's own comment warns about.
   */
  it('keeps grants scoped to an evaluation when the global roles are saved', async () => {
    const scoped = { role: 'evaluator' as const, evaluation_id: 'e-9' }
    const put = vi.spyOn(api.users, 'putGrants').mockResolvedValue({ data: aPerson(), meta: {} })
    const user = await openPanel(
      aPerson({ grants: [{ role: 'organiser', evaluation_id: null }, scoped] }),
    )

    await user.click(await screen.findByRole('checkbox', { name: /Viewer/ }))
    await user.click(screen.getByRole('button', { name: /save roles/i }))

    expect(put).toHaveBeenCalledWith({
      userId: 'u-1',
      requestBody: { grants: [{ role: 'organiser' }, { role: 'viewer' }, scoped] },
    })
  })

  it('offers the four portal roles and nothing else', async () => {
    await openPanel()
    const boxes = await screen.findAllByRole('checkbox')
    expect(
      boxes.map((box) => box.closest('label')?.querySelector('.es-roles__name')?.textContent),
    ).toEqual(['Administrator', 'Organiser', 'Evaluator', 'Viewer'])
  })

  /**
   * Examiner is not offered here, so a save that sent only the ticked
   * boxes would sign an examiner out of the Spell Bee app for good.
   */
  it("keeps an examiner's desktop-app role when their roles are saved", async () => {
    const examiner = { role: 'examiner' as const, evaluation_id: null }
    const put = vi.spyOn(api.users, 'putGrants').mockResolvedValue({ data: aPerson(), meta: {} })
    const user = await openPanel(aPerson({ grants: [examiner] }))

    expect(await screen.findByText(/Examiner \(Spell Bee desktop app\)/)).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: /Viewer/ }))
    await user.click(screen.getByRole('button', { name: /save roles/i }))

    expect(put).toHaveBeenCalledWith({
      userId: 'u-1',
      requestBody: { grants: [{ role: 'viewer' }, examiner] },
    })
  })

  it('sends only the fields that changed', async () => {
    const update = vi
      .spyOn(api.users, 'updateUser')
      .mockResolvedValue({ data: aPerson(), meta: {} })
    const user = await openPanel()

    const name = await screen.findByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Rohan K')
    await user.click(screen.getByRole('button', { name: /save details/i }))

    expect(update).toHaveBeenCalledWith({ userId: 'u-1', requestBody: { name: 'Rohan K' } })
  })

  it("surfaces the API's refusal rather than a generic one", async () => {
    vi.spyOn(api.users, 'deleteUser').mockRejectedValue(anApiError('conflict', 409))
    const user = await openPanel()

    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('stub: conflict')
  })
})

/**
 * The API refuses all three of these for your own account, and its reason is
 * good: an administrator who demotes themselves cannot undo it. Showing the
 * buttons and letting the request fail would teach people that the screen is
 * unreliable, so they are not shown.
 */
describe('your own account', () => {
  async function openMyself() {
    const me = aPerson({ id: ME, name: 'Asha Venkatesh', email: 'asha@school.example' })
    listReturns([me])
    renderUsers()
    const user = userEvent.setup()
    await user.click(await screen.findAllByText('Asha Venkatesh').then((all) => all[0]!))
    return user
  }

  it('cannot be disabled or removed from here', async () => {
    await openMyself()

    expect(
      await screen.findByText(/cannot disable or remove your own account/i),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeNull()
  })

  it('cannot have its own roles changed from here', async () => {
    await openMyself()

    expect(await screen.findByText(/Another administrator has to change them/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /save roles/i })).toBeNull()
  })

  it('can still have its name corrected', async () => {
    await openMyself()
    expect(await screen.findByRole('button', { name: /save details/i })).toBeInTheDocument()
  })
})

/**
 * Found by driving the real screen: removing somebody refetched their device
 * list, which asks the API for a user it has just soft-deleted. A 404,
 * retried twice, three red lines in the console for a request that should
 * never have been sent.
 */
describe('the device list', () => {
  it('is not refetched when the user is written to', async () => {
    const devices = vi.spyOn(api.users, 'listDevices').mockResolvedValue({ data: [], meta: {} })
    const disable = vi
      .spyOn(api.users, 'disableUser')
      .mockResolvedValue({ data: aPerson(), meta: {} })
    listReturns([aPerson()])
    renderUsers()

    const user = userEvent.setup()
    await user.click(await screen.findByText('Rohan Kumar'))
    await screen.findByRole('heading', { name: 'Details' })
    expect(devices).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Disable' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    // The toast lives in <Toaster/>, which App renders and this harness does
    // not, so the write itself is what there is to wait for.
    await waitFor(() => expect(disable).toHaveBeenCalled())

    // Disabling an account does not revoke its laptops -- that is a separate
    // action with its own button -- so there is nothing here to refresh.
    expect(devices).toHaveBeenCalledTimes(1)
  })
})

describe('roleNames', () => {
  it('says when a role is only for one evaluation', () => {
    expect(roleNames(aPerson({ grants: [{ role: 'evaluator', evaluation_id: 'e-1' }] }))).toEqual([
      'Evaluator (one evaluation)',
    ])
  })

  it('spells a global role plainly', () => {
    expect(roleNames(aPerson({ grants: [{ role: 'admin', evaluation_id: null }] }))).toEqual([
      'Administrator',
    ])
  })
})

describe('lastSeen', () => {
  /** "Never" is the answer for an invitation nobody has accepted. */
  it('reads an account nobody has used', () => {
    expect(lastSeen(null)).toBe('Never')
  })

  it.each([
    [0, 'Today'],
    [1, 'Yesterday'],
    [5, '5 days ago'],
    [65, '2 months ago'],
  ])('renders %i days ago as %s', (days, expected) => {
    const when = new Date(Date.now() - days * 86_400_000).toISOString()
    expect(lastSeen(when)).toBe(expected)
  })
})
