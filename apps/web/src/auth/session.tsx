import type { UserOut } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, use, useMemo } from 'react'
import type { ReactNode } from 'react'

import { api, isUnauthenticated } from '../api/client'
import { roleOf, type Role } from './roles'

export interface Session {
  user: UserOut
  role: Role
}

type State =
  { status: 'loading' } | { status: 'signed-out' } | { status: 'signed-in'; session: Session }

interface SessionValue {
  state: State
  /** Called by the sign-in screen once the API has accepted the password. */
  signedIn: (user: UserOut) => void
  signOut: () => Promise<void>
  /** Re-reads /auth/me. Used after a password change, which rotates CSRF. */
  refresh: () => Promise<void>
}

const SessionContext = createContext<SessionValue | null>(null)

export const SESSION_KEY = ['session'] as const

/**
 * Who is signed in.
 *
 * The portal asks the server rather than trusting anything in the browser.
 * The session lives in an httponly cookie that JavaScript cannot read, so
 * there is nothing local to consult: `/auth/me` is the only source, and a
 * 401 from it is the only reliable "signed out".
 *
 * The three states matter. With only signed-in and signed-out, the first
 * paint of a reload shows the sign-in screen to someone who is signed in,
 * and it shows for as long as the request takes.
 *
 * It is a query rather than a `useEffect` that sets state. The effect
 * version works, but it re-implements caching, de-duplication and retry by
 * hand — and React's own lint rules now object to setting state from an
 * effect, which is a fair description of why that shape goes wrong.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: SESSION_KEY,
    queryFn: async () => {
      try {
        return (await api.auth.me()).data
      } catch (error) {
        // A 401 is the answer, not a failure: this person is signed out.
        // Returning null rather than throwing keeps it out of the error
        // path, so nothing retries it and nothing logs it as a problem.
        if (isUnauthenticated(error)) return null
        throw error
      }
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

  const signOut = useMutation({
    mutationFn: () => api.auth.logout(),
    // Whatever the server said. If the call failed because the session was
    // already gone, staying signed-in in the UI is the worst of both
    // worlds: nothing works and the portal insists it should.
    onSettled: () => queryClient.setQueryData(SESSION_KEY, null),
  })

  const value = useMemo<SessionValue>(() => {
    const user = query.data ?? null

    // An error here is not evidence that this person is signed out — the API
    // could be down — but there is nothing to render for them either, and
    // the sign-in screen is where the real error can be reported.
    const state: State = query.isPending
      ? { status: 'loading' }
      : user
        ? { status: 'signed-in', session: { user, role: roleOf(user) } }
        : { status: 'signed-out' }

    return {
      state,
      signedIn: (next) => queryClient.setQueryData(SESSION_KEY, next),
      signOut: async () => {
        await signOut.mutateAsync().catch(() => undefined)
      },
      refresh: async () => {
        await queryClient.invalidateQueries({ queryKey: SESSION_KEY })
      },
    }
  }, [query.isPending, query.data, queryClient, signOut])

  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSession(): SessionValue {
  const value = use(SessionContext)
  if (!value) throw new Error('useSession must be used inside <SessionProvider>')
  return value
}

/** The signed-in session, for screens that only render behind RequireAuth. */
export function useCurrentSession(): Session {
  const { state } = useSession()
  if (state.status !== 'signed-in') {
    throw new Error('useCurrentSession must be used inside a guarded route')
  }
  return state.session
}
