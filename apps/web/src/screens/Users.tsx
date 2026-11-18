import type { UserDetail } from '@extraschool/api-client'
import { Button, Pager } from '@extraschool/ui'
import { useState } from 'react'

import { errorMessage } from '../api/client'
import { AddUser } from '../users/AddUser'
import { UserFilterBar } from '../users/UserFilterBar'
import { UserPanel } from '../users/UserPanel'
import { UserTable } from '../users/UserTable'
import { USER_PAGE_SIZE, useUserFilters } from '../users/userFilters'
import { useUsers } from '../users/useUsers'

/**
 * PT-002. Who can reach the portal, and as what.
 *
 * Only an administrator renders this -- the route is guarded, and every
 * endpoint behind it requires USERS_READ or USERS_WRITE, which no other
 * role holds. The guard is a courtesy; the API is the authority.
 */
export function Users() {
  const { filters, setFilter, reset, isFiltered } = useUserFilters()
  const users = useUsers(filters)
  const [open, setOpen] = useState<UserDetail | null>(null)
  const [adding, setAdding] = useState(false)

  const rows = users.data?.data ?? []
  const total = users.data?.meta?.total ?? 0

  // The panel holds a row from a page that a refetch may have replaced --
  // after a rename, or after a role change moved somebody. Re-reading it
  // from the current page keeps what is on screen in step with the table
  // behind it, and drops the panel if the row has gone.
  const current = open ? (rows.find((row) => row.id === open.id) ?? open) : null

  return (
    <div className="es-page">
      <header className="es-hero es-hero--plain">
        <div className="es-hero__top">
          <div>
            <h1>Users and privileges</h1>
            <p className="es-hero__lede">Who can sign in to the portal, and what they may do</p>
          </div>
        </div>

        <div className="es-hero__bar">
          <p className="es-hero__note es-muted">
            New accounts choose their own password from an emailed link.
          </p>
          <div className="es-hero__actions">
            <Button variant="primary" onClick={() => setAdding(true)}>
              Add someone
            </Button>
          </div>
        </div>
      </header>

      <UserFilterBar
        filters={filters}
        setFilter={setFilter}
        reset={reset}
        isFiltered={isFiltered}
      />

      {users.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(users.error, 'The list of people could not be loaded.')}{' '}
          <button type="button" className="es-linkBtn" onClick={() => void users.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <UserTable
            users={rows}
            onOpen={setOpen}
            /* Only when there is no Pager, which already says "Showing 1-20
               of 64". Two counts an inch apart agree on nothing but the
               total and invite a reader to work out the difference. */
            footer={
              users.isPending || rows.length === 0 || total > USER_PAGE_SIZE
                ? null
                : `Showing ${rows.length.toLocaleString('en-IN')} of ${total.toLocaleString(
                    'en-IN',
                  )} ${total === 1 ? 'person' : 'people'}`
            }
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

          {total > USER_PAGE_SIZE && (
            <Pager
              page={filters.page}
              pageSize={USER_PAGE_SIZE}
              total={total}
              itemLabel="people"
              onPageChange={(page) => setFilter({ page })}
            />
          )}
        </>
      )}

      <UserPanel user={current} onClose={() => setOpen(null)} />
      <AddUser open={adding} onClose={() => setAdding(false)} />
    </div>
  )
}
