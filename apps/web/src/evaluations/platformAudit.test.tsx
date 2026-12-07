import type { AuditLineOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { PlatformAudit } from '../screens/PlatformAudit'
import { aUser, choose, renderApp, signedInAs } from '../test-utils'

const META = { request_id: null }

function aLine(overrides: Partial<AuditLineOut>): AuditLineOut {
  return {
    id: 1,
    at: '2026-12-07T10:30:00Z',
    actor_id: 'u-1',
    actor_name: 'Hello Admin',
    action: 'word.added',
    what: 'Word added',
    target: 'atlas',
    detail: {},
    ...overrides,
  }
}

function render() {
  signedInAs(aUser({ roles: ['admin'] as never }))
  vi.spyOn(api.users, 'platformAuditOptions').mockResolvedValue({
    data: {
      actors: [{ id: 'u-1', name: 'Hello Admin' }],
      actions: [
        { key: 'roles.changed', label: 'Roles changed' },
        { key: 'word.added', label: 'Word added' },
      ],
    },
    meta: META,
  })
  const lines = vi.spyOn(api.users, 'platformAuditLines').mockResolvedValue({
    data: [
      aLine({
        id: 2,
        action: 'roles.changed',
        what: 'Roles changed',
        target: 'Ravi (ravi@school.in)',
        detail: { removed: ['Viewer'], added: ['Admin'] },
      }),
      aLine({ id: 1 }),
    ],
    meta: { request_id: null, total: 2, has_more: false, next_cursor: null },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/admin/audit" element={<PlatformAudit />} />
      </Route>
    </Routes>,
    { route: '/admin/audit' },
  )
  return lines
}

describe('platform audit log (SH-015)', () => {
  it('shows who changed whose roles, in words', async () => {
    render()
    const row = (await screen.findByText('Ravi (ravi@school.in)')).closest('tr') as HTMLElement
    expect(within(row).getByText('Roles changed')).toBeVisible()
    expect(row).toHaveTextContent('Hello Admin')
    expect(row).toHaveTextContent('removed Viewer')
    expect(row).toHaveTextContent('added Admin')
  })

  it('filters by the platform families, and the CSV is the platform one', async () => {
    const lines = render()
    const user = userEvent.setup()
    await screen.findByText('Ravi (ravi@school.in)')

    await choose(user, 'What', 'Roles')
    await waitFor(() =>
      expect(lines).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'roles' })),
    )
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/audit.csv?action=roles',
    )
  })
})
