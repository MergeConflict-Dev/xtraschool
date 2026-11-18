import type { UserDetail } from '@extraschool/api-client'
import { Card, Pill, Table, type Column } from '@extraschool/ui'
import type { ReactNode } from 'react'

import { ROLE_LABELS, isRole } from '../auth/roles'

interface Props {
  users: readonly UserDetail[]
  onOpen: (user: UserDetail) => void
  empty: ReactNode
  /** "Showing 7 of 7 people", under the rows. Omitted while loading. */
  footer?: ReactNode
}

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

/**
 * How long ago, in words.
 *
 * An exact timestamp is the wrong unit for "is this account in use": nobody
 * compares two dates in their head, and the question being asked is really
 * "recently, or not for months".
 */
export function lastSeen(value: string | null | undefined): string {
  if (!value) return 'Never'

  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 30) return `${days} days ago`
  if (days < 365) return `${Math.floor(days / 30)} months ago`
  return WHEN.format(new Date(value))
}

/**
 * The roles a person holds, most capable first.
 *
 * A grant carries an evaluation id, and one scoped to a single contest is
 * not the same privilege as the global version -- so it says which, rather
 * than letting a reader assume the broader one.
 */
export function roleNames(user: UserDetail): string[] {
  const grants = user.grants ?? []
  return grants.map((grant) => {
    const label = isRole(grant.role) ? ROLE_LABELS[grant.role] : grant.role
    return grant.evaluation_id ? `${label} (one evaluation)` : label
  })
}

export function UserTable({ users, onOpen, empty, footer }: Props) {
  const columns: Column<UserDetail>[] = [
    {
      key: 'name',
      header: 'Name',
      sortable: true,
      render: (user) => (
        <div className="es-stack">
          <span>{user.name}</span>
          <span className="es-stack__sub">{user.email}</span>
        </div>
      ),
    },
    {
      key: 'roles',
      header: 'Roles',
      render: (user) => {
        const names = roleNames(user)
        // An account with no grant can sign in and do nothing, which is a
        // state worth seeing rather than an empty cell that reads as a
        // rendering bug.
        if (names.length === 0) return <span className="es-muted">No roles yet</span>
        return (
          <span className="es-pills">
            {names.map((name) => (
              <Pill key={name}>{name}</Pill>
            ))}
          </span>
        )
      },
    },
    {
      key: 'status',
      header: 'Status',
      width: '130px',
      render: (user) =>
        user.is_active ? (
          <Pill tone="success" dot>
            Active
          </Pill>
        ) : (
          <Pill tone="danger" dot>
            Disabled
          </Pill>
        ),
    },
    {
      key: 'last_login_at',
      header: 'Last seen',
      width: '130px',
      render: (user) => <span className="es-muted">{lastSeen(user.last_login_at)}</span>,
    },
    {
      key: 'created_at',
      header: 'Added',
      width: '120px',
      render: (user) => WHEN.format(new Date(user.created_at)),
    },
  ]

  return (
    <Card flush>
      <Table
        caption="People with portal accounts"
        columns={columns}
        rows={users}
        rowKey={(user) => user.id}
        onRowClick={onOpen}
        empty={empty}
      />
      {users.length > 0 && footer && (
        <div className="es-tableFoot">
          <span>{footer}</span>
        </div>
      )}
    </Card>
  )
}
