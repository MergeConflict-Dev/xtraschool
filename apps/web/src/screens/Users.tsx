import type { UserDetail } from '@extraschool/api-client'
import { Button, Card, toast } from '@extraschool/ui'
import { useState, type ReactNode } from 'react'

import { errorMessage } from '../api/client'
import { FILTER_ROLES, ROLE_LABELS, type FilterRole } from '../auth/roles'
import { useCurrentSession } from '../auth/session'
import { SearchBox } from '../filters/SearchBox'
import { AccountActionConfirm, type AccountAction } from '../users/AccountAction'
import { AddUser } from '../users/AddUser'
import { UserPanel } from '../users/UserPanel'
import { UserTable } from '../users/UserTable'
import {
  STATUS_CHOICES,
  USER_PAGE_SIZE,
  USER_SORTS,
  useUserFilters,
  type UserSortValue,
  type UserStatus,
} from '../users/userFilters'
import { useUserCounts, useUsers } from '../users/useUsers'

const N = new Intl.NumberFormat('en-IN')

/** Plural, for the tabs: "Administrators", "Organisers". */
const TAB_LABEL: Record<FilterRole, string> = {
  admin: `${ROLE_LABELS.admin}s`,
  organiser: `${ROLE_LABELS.organiser}s`,
  evaluator: `${ROLE_LABELS.evaluator}s`,
  viewer: `${ROLE_LABELS.viewer}s`,
  // Last, and the only tab whose people this screen cannot create or
  // promote from the Add form -- the desktop app's sign-in makes them.
  // It is here because they were invisible without it: the list dropped
  // examiner-only accounts, so an administrator looking for one found an
  // empty screen and no way to tell whether the account existed.
  examiner: `${ROLE_LABELS.examiner}s`,
}

/**
 * PT-002. Who can reach the portal, and as what.
 *
 * Laid out after the client's sample: role tabs with counts over one card
 * that holds the search, the status filter, the sort, the people and the
 * paging. No row checkboxes -- there is no bulk action to select for, and
 * a box that does nothing invites a click that does nothing.
 *
 * Only an administrator renders this -- the route is guarded, and every
 * endpoint behind it requires USERS_READ or USERS_WRITE, which no other
 * role holds. The guard is a courtesy; the API is the authority.
 */
export function Users() {
  const me = useCurrentSession()
  const { filters, setFilter, reset, isFiltered } = useUserFilters()
  const users = useUsers(filters)
  const counts = useUserCounts()
  const [open, setOpen] = useState<UserDetail | null>(null)
  const [adding, setAdding] = useState(false)
  const [acting, setActing] = useState<{ user: UserDetail; action: AccountAction } | null>(null)

  const rows = users.data?.data ?? []
  const total = users.data?.meta?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / USER_PAGE_SIZE))
  const first = total === 0 ? 0 : (filters.page - 1) * USER_PAGE_SIZE + 1
  const last = Math.min(filters.page * USER_PAGE_SIZE, total)

  // The panel holds a row from a page that a refetch may have replaced --
  // after a rename, or after a role change moved somebody. Re-reading it
  // from the current page keeps what is on screen in step with the table
  // behind it, and drops the panel if the row has gone.
  const current = open ? (rows.find((row) => row.id === open.id) ?? open) : null

  return (
    <div className="es-page es-users">
      <header className="es-pageHead">
        <div>
          <h1>Users</h1>
          <p className="es-pageHead__lede">Who can sign in to the portal, and what they may do.</p>
        </div>
        <Button variant="primary" className="es-pageHead__cta" onClick={() => setAdding(true)}>
          <span aria-hidden="true">+</span> Add someone
        </Button>
      </header>

      <div className="es-tabs" role="tablist" aria-label="Role">
        <Tab
          selected={filters.role === null}
          count={counts.all}
          onClick={() => setFilter({ role: null })}
        >
          All
        </Tab>
        {FILTER_ROLES.map((role) => (
          <Tab
            key={role}
            selected={filters.role === role}
            count={counts[role]}
            onClick={() => setFilter({ role })}
          >
            {TAB_LABEL[role]}
          </Tab>
        ))}
      </div>

      <Card flush className="es-people">
        <div className="es-people__head">
          <h2 className="es-people__title">
            People
            {!users.isPending && <span className="es-people__count">{N.format(total)}</span>}
          </h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={filters.q}
                onSearch={(value) => setFilter({ q: value })}
                placeholder="Name or email"
              />
            </div>
            <ToolSelect
              label="Status"
              icon={<path d="M2.5 4h11M4.5 8h7M6.5 12h3" strokeWidth="1.6" strokeLinecap="round" />}
              value={filters.status ?? ''}
              active={filters.status !== null}
              onChange={(value) =>
                setFilter({ status: value === '' ? null : (value as UserStatus) })
              }
            >
              {STATUS_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.value === '' ? 'Filter' : choice.label}
                </option>
              ))}
            </ToolSelect>
            <ToolSelect
              label="Sort"
              icon={
                <path
                  d="M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5M11 13V3M11 3 8.5 5.5M11 3l2.5 2.5"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              }
              value={filters.sort}
              onChange={(value) => setFilter({ sort: value as UserSortValue })}
            >
              {USER_SORTS.map((sort) => (
                <option key={sort.value} value={sort.value}>
                  {sort.label}
                </option>
              ))}
            </ToolSelect>
          </div>
        </div>

        {users.isError ? (
          <p className="es-notice es-people__notice" role="alert">
            {errorMessage(users.error, 'The list of people could not be loaded.')}{' '}
            <button type="button" className="es-linkBtn" onClick={() => void users.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <UserTable
            users={rows}
            meId={me.user.id}
            onOpen={setOpen}
            onAction={(user, action) => setActing({ user, action })}
            empty={
              users.isPending ? (
                'Loading…'
              ) : isFiltered ? (
                <span>
                  Nobody matches these filters.{' '}
                  <button type="button" className="es-linkBtn" onClick={reset}>
                    Clear them
                  </button>
                  .
                </span>
              ) : (
                // Unreachable in practice -- somebody is signed in to be
                // reading this -- but an empty table with no words in it
                // reads as a broken screen, so it says something anyway.
                'No accounts yet.'
              )
            }
          />
        )}

        <nav className="es-people__foot" aria-label="Pagination">
          <span>
            {users.isPending
              ? ' '
              : total === 0
                ? 'Nobody to show'
                : `Showing ${first}–${last} of ${N.format(total)}`}
          </span>
          <span className="es-people__pages">
            <Button
              size="sm"
              disabled={filters.page <= 1}
              onClick={() => setFilter({ page: filters.page - 1 })}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={filters.page >= pageCount}
              onClick={() => setFilter({ page: filters.page + 1 })}
            >
              Next
            </Button>
          </span>
        </nav>
      </Card>

      <UserPanel user={current} onClose={() => setOpen(null)} />
      <AddUser open={adding} onClose={() => setAdding(false)} />
      <AccountActionConfirm
        user={acting?.user ?? null}
        action={acting?.action ?? null}
        onCancel={() => setActing(null)}
        onDone={() => setActing(null)}
        onError={(message) => toast.error(message)}
      />
    </div>
  )
}

function Tab({
  selected,
  count,
  onClick,
  children,
}: {
  selected: boolean
  count: number | undefined
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className="es-tabs__tab"
      onClick={onClick}
    >
      {children}
      {count !== undefined && <span className="es-tabs__count">{N.format(count)}</span>}
    </button>
  )
}

/**
 * A native select dressed as a toolbar button.
 *
 * Native for the same reasons as Pick: keyboard, type-ahead and the phone's
 * own picker come free. The label is for screen readers; the chosen option
 * is what a sighted reader needs, and it is already on the button.
 */
function ToolSelect({
  label,
  icon,
  value,
  active = false,
  onChange,
  children,
}: {
  label: string
  icon: ReactNode
  value: string
  active?: boolean
  onChange: (value: string) => void
  children: ReactNode
}) {
  return (
    <label className="es-toolSelect" data-active={active || undefined}>
      <span className="es-sr-only">{label}</span>
      <svg
        className="es-toolSelect__icon"
        viewBox="0 0 16 16"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        {icon}
      </svg>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
    </label>
  )
}
