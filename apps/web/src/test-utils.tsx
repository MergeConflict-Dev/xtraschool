import { ApiError, type UserOut } from '@extraschool/api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, type RenderResult } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import type { UserEvent } from '@testing-library/user-event'
import { vi } from 'vitest'

import { api } from './api/client'
import { SessionProvider } from './auth/session'

export function aUser(overrides: Partial<UserOut> = {}): UserOut {
  return {
    id: 'a3f1c2d4-0000-4000-8000-000000000001',
    email: 'asha@school.example',
    name: 'Asha Venkatesh',
    must_change_password: false,
    last_login_at: null,
    // Admin by default so a test that is not about roles behaves like a
    // signed-in member of staff. A test that cares passes its own.
    roles: ['admin'],
    ...overrides,
  }
}

/**
 * The API throws `ApiError`, whose `body` carries the RFC 7807 problem.
 *
 * A real one, not a shaped object: `client.ts` narrows on `instanceof
 * ApiError` before reading the body, so a look-alike would take the
 * "no network" branch and every error-code test would pass for the
 * wrong reason.
 */
export function anApiError(code: string, status = 400): ApiError {
  return new ApiError(
    { method: 'GET', url: '/api/stub' },
    {
      url: '/api/stub',
      ok: false,
      status,
      statusText: code,
      body: { code, detail: `stub: ${code}` },
    },
    code,
  )
}

/** `/auth/me` answers with this user. */
export function signedInAs(user: UserOut = aUser()): void {
  vi.spyOn(api.auth, 'me').mockResolvedValue({ data: user, meta: {} })
}

/** `/auth/me` answers 401, which is what "signed out" looks like. */
export function signedOut(): void {
  vi.spyOn(api.auth, 'me').mockRejectedValue(anApiError('unauthenticated', 401))
}

export function renderApp(
  ui: ReactNode,
  { route = '/', state }: { route?: string; state?: unknown } = {},
): RenderResult {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[state === undefined ? route : { pathname: route, state }]}>
        <SessionProvider>{ui}</SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/**
 * Pick an option from a SearchSelect -- the searchable filter dropdowns --
 * the way a person does: open it by its label, click the option.
 */
export async function choose(
  user: UserEvent,
  label: string | RegExp,
  option: string | RegExp,
): Promise<void> {
  await user.click(await screen.findByRole('button', { name: label }))
  await user.click(await screen.findByRole('option', { name: option }))
}
