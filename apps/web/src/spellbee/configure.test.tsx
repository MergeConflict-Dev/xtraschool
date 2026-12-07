import type { UserOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { SpellBee } from '../screens/SpellBee'
import { aUser, anApiError, renderApp, signedInAs } from '../test-utils'

/**
 * Configure: which contests examiners may run.
 *
 * Two checkboxes with a very long reach. Turning one off takes it off the
 * setup screen of every examiner's laptop, so the two things worth proving
 * here are that only an Admin can get at it, and that the panel will not
 * let anybody turn both off.
 */

type Scopes = Array<'state' | 'national'>

function scopesAre(scopes: Scopes) {
  return vi
    .spyOn(api.settings, 'getSpellbeeSettings')
    .mockResolvedValue({ data: { scopes }, meta: { request_id: null } })
}

function savesAs(scopes: Scopes) {
  return vi
    .spyOn(api.settings, 'putSpellbeeSettings')
    .mockResolvedValue({ data: { scopes }, meta: { request_id: null } })
}

function renderSpellBee(user: UserOut = aUser()) {
  signedInAs(user)
  return renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/spell-bee" element={<SpellBee />} />
      </Route>
    </Routes>,
    { route: '/spell-bee' },
  )
}

/** Open the panel and hand back its dialog. */
async function openConfigure(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Configure' }))
  return screen.findByRole('dialog')
}

function box(dialog: HTMLElement, name: 'State' | 'National') {
  return within(dialog).getByRole('checkbox', { name: new RegExp(`^${name}`) })
}

beforeEach(() => {
  vi.spyOn(api.spellbee, 'listWords').mockResolvedValue({
    data: [],
    meta: { total: 0, has_more: false, next_cursor: null },
  })
  vi.spyOn(api.spellbee, 'wordStats').mockResolvedValue({
    data: { total: 0, level_1: 0, level_2: 0, classes: 0 },
    meta: { request_id: null },
  })
  vi.spyOn(api.spellbee, 'audioProgress').mockResolvedValue({
    data: { spoken: 0, speakable: 0, pending: 0, never_played: 0, done: true },
    meta: { request_id: null },
  })
  // jsdom has no speech synthesis, and the screen under this panel uses it.
  vi.stubGlobal('speechSynthesis', undefined)
})

describe('who may configure it', () => {
  it('offers it to an administrator', async () => {
    scopesAre(['state', 'national'])

    renderSpellBee()

    expect(await screen.findByRole('button', { name: 'Configure' })).toBeInTheDocument()
  })

  it('keeps it away from an organiser', async () => {
    // An Organiser owns the word list; which contests run at all is the
    // platform's decision. Only an Admin may save it, so a button here
    // would be a panel whose Save always answers 403.
    const asked = scopesAre(['state', 'national'])

    renderSpellBee(aUser({ roles: ['organiser'] }))

    await screen.findByRole('heading', { name: 'Spell Bee' })
    expect(screen.queryByRole('button', { name: 'Configure' })).toBeNull()
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('the panel', () => {
  it('is not asked for until it is opened', async () => {
    // Nothing on the word list changes with this setting, so loading it
    // with the page would be a request to answer a question nobody asked.
    const asked = scopesAre(['state'])
    const user = userEvent.setup()

    renderSpellBee()
    await screen.findByRole('button', { name: 'Configure' })
    expect(asked).not.toHaveBeenCalled()

    await openConfigure(user)
    await waitFor(() => expect(asked).toHaveBeenCalled())
  })

  it('shows what is on and what is off', async () => {
    scopesAre(['national'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)

    await waitFor(() => expect(box(dialog, 'National')).toBeChecked())
    expect(box(dialog, 'State')).not.toBeChecked()
  })

  it('will not let the last one be turned off', async () => {
    // The rule the whole panel exists to protect. None is not a setting --
    // it is every examiner opening the app to a setup screen with no
    // button on it and nothing to explain why.
    scopesAre(['state'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)

    await waitFor(() => expect(box(dialog, 'State')).toBeChecked())
    expect(box(dialog, 'State')).toBeDisabled()
    expect(within(dialog).getByText(/cannot be turned off/i)).toBeInTheDocument()
  })

  it('frees the other one as soon as a second is ticked', async () => {
    scopesAre(['state'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)
    await waitFor(() => expect(box(dialog, 'State')).toBeDisabled())

    await user.click(box(dialog, 'National'))

    expect(box(dialog, 'State')).toBeEnabled()
    expect(box(dialog, 'National')).toBeEnabled()
  })

  it('saves what is ticked, in our order', async () => {
    // The examiner app lists them state-then-national whatever came back,
    // and so does this -- the two should not disagree about the order.
    scopesAre(['state', 'national'])
    const saved = savesAs(['state'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)
    await waitFor(() => expect(box(dialog, 'National')).toBeChecked())
    await user.click(box(dialog, 'National'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saved).toHaveBeenCalledWith({ requestBody: { scopes: ['state'] } }))
  })

  it('keeps Save out of reach until something is different', async () => {
    // Pressing Save on an unchanged value writes nothing and audits
    // nothing, so the button should not invite it.
    scopesAre(['state', 'national'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)
    await waitFor(() => expect(box(dialog, 'State')).toBeChecked())
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()

    await user.click(box(dialog, 'State'))

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('stays open when the save fails', async () => {
    // Closing on a failure would leave somebody believing a setting they
    // can only check by opening the panel again.
    scopesAre(['state', 'national'])
    const refused = vi
      .spyOn(api.settings, 'putSpellbeeSettings')
      .mockRejectedValue(anApiError('forbidden', 403))
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)
    await waitFor(() => expect(box(dialog, 'State')).toBeChecked())
    await user.click(box(dialog, 'State'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(refused).toHaveBeenCalled())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(box(screen.getByRole('dialog'), 'State')).not.toBeChecked()
  })

  it('forgets an abandoned edit', async () => {
    // Cancel means cancel: reopening should show what is saved, not what
    // somebody half-did a minute ago.
    scopesAre(['state', 'national'])
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)
    await waitFor(() => expect(box(dialog, 'State')).toBeChecked())
    await user.click(box(dialog, 'State'))
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    const again = await openConfigure(user)
    expect(box(again, 'State')).toBeChecked()
    expect(box(again, 'National')).toBeChecked()
  })

  it('offers a way back when the setting cannot be read', async () => {
    const asked = vi
      .spyOn(api.settings, 'getSpellbeeSettings')
      .mockRejectedValue(anApiError('internal_error', 500))
    const user = userEvent.setup()
    renderSpellBee()

    const dialog = await openConfigure(user)

    const retry = await within(dialog).findByRole('button', { name: /try again/i })
    expect(within(dialog).queryByRole('checkbox')).toBeNull()

    asked.mockResolvedValue({ data: { scopes: ['state'] }, meta: { request_id: null } })
    await user.click(retry)

    await waitFor(() => expect(box(dialog, 'State')).toBeChecked())
  })
})
