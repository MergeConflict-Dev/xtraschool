import type { GrantIn, UserDetail, UserIn, UserPatch } from '@extraschool/api-client'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { FILTER_ROLES, type FilterRole } from '../auth/roles'
import { SESSION_KEY } from '../auth/session'
import { USER_PAGE_SIZE, type UserFilters } from './userFilters'

/**
 * Every users query starts with this prefix, so one invalidation after a
 * write refreshes the table whatever page or filter it is showing.
 * Invalidating the exact key would leave the other pages stale, and paging
 * back to one would show the account that was just removed.
 */
export const USERS_KEY = ['users'] as const

export function usersQueryKey(filters: UserFilters) {
  return [...USERS_KEY, filters] as const
}

export function useUsers(filters: UserFilters) {
  return useQuery({
    queryKey: usersQueryKey(filters),
    queryFn: () =>
      api.users.listUsers({
        page: filters.page,
        pageSize: USER_PAGE_SIZE,
        sort: filters.sort,
        // The Pager needs a last page to draw, which costs a second query.
        // Worth it on a table somebody pages through looking for one person.
        includeTotal: true,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.role ? { role: filters.role } : {}),
        ...(filters.status ? { isActive: filters.status === 'active' } : {}),
      }),
    // The rows stay up while the next page loads, so paging does not blink
    // the table out and jump the scroll position to the top.
    placeholderData: (previous) => previous,
  })
}

/**
 * How many people hold each portal role, for the tabs over the table.
 *
 * One request per tab, each asking for a single row and the total. Five
 * tiny queries rather than a counts endpoint, because the list endpoint
 * already answers the question exactly as the table will once the tab is
 * chosen -- a separate count could disagree with it. Under USERS_KEY, so a
 * role change or a removal moves the numbers too.
 */
export function useUserCounts(): Record<'all' | FilterRole, number | undefined> {
  const tabs = [null, ...FILTER_ROLES] as const
  const results = useQueries({
    queries: tabs.map((role) => ({
      queryKey: [...USERS_KEY, 'count', role] as const,
      queryFn: () =>
        api.users.listUsers({
          page: 1,
          pageSize: 1,
          includeTotal: true,
          ...(role ? { role } : {}),
        }),
      staleTime: 30_000,
    })),
  })
  const total = (index: number) => results[index]?.data?.meta?.total ?? undefined
  return {
    all: total(0),
    admin: total(1),
    organiser: total(2),
    evaluator: total(3),
    viewer: total(4),
    examiner: total(5),
  }
}

/**
 * The examiner laptops one person has signed in on.
 *
 * Only fetched when a panel is open on a user, and never prefetched for a
 * page of rows: it is one request per user and nobody opens twenty.
 *
 * Its own key root rather than a child of USERS_KEY, which it was until a
 * round trip against the running API showed why. Nothing a user write does
 * changes this list -- disabling an account does not revoke its laptops,
 * which is a separate action -- so a shared prefix meant every write
 * refetched it. After a *removal* that refetch asks for a user the API has
 * just soft-deleted, which is a 404, retried twice, three red lines in the
 * console for a request that should never have been sent.
 */
export const DEVICES_KEY = ['user-devices'] as const

export function useDevices(userId: string | null) {
  return useQuery({
    queryKey: [...DEVICES_KEY, userId] as const,
    queryFn: () => api.users.listDevices({ userId: userId as string }),
    enabled: userId !== null,
  })
}

/**
 * After any write.
 *
 * The session goes too, and that is not belt and braces: an administrator
 * editing their own name, or being granted a role they did not have, would
 * otherwise keep seeing the old one in the header until they reloaded.
 * `/auth/me` is what the header reads.
 */
function useInvalidateUsers() {
  const queryClient = useQueryClient()
  return async () => {
    await queryClient.invalidateQueries({ queryKey: USERS_KEY })
    await queryClient.invalidateQueries({ queryKey: SESSION_KEY })
  }
}

export function useCreateUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (body: UserIn) => api.users.createUser({ requestBody: body }),
    onSuccess: invalidate,
  })
}

export function useUpdateUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UserPatch }) =>
      api.users.updateUser({ userId: id, requestBody: patch }),
    onSuccess: invalidate,
  })
}

/**
 * The whole set, every time.
 *
 * PUT rather than a merge, matching the API: with a partial update "remove
 * this role" and "leave the others alone" are the same request, which is
 * how a privilege survives being taken away.
 */
export function useSetGrants() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: ({ id, grants }: { id: string; grants: GrantIn[] }) =>
      api.users.putGrants({ userId: id, requestBody: { grants } }),
    onSuccess: invalidate,
  })
}

export function useDisableUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (user: UserDetail) => api.users.disableUser({ userId: user.id }),
    onSuccess: invalidate,
  })
}

export function useEnableUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (user: UserDetail) => api.users.enableUser({ userId: user.id }),
    onSuccess: invalidate,
  })
}

export function useRemoveUser() {
  const invalidate = useInvalidateUsers()
  return useMutation({
    mutationFn: (user: UserDetail) => api.users.deleteUser({ userId: user.id }),
    onSuccess: invalidate,
  })
}

export function useRevokeDevice() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, deviceId }: { userId: string; deviceId: string }) =>
      api.users.revokeDevice({ userId, deviceId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: DEVICES_KEY }),
  })
}
