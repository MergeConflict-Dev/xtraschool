import type { UserDetail } from '@extraschool/api-client'
import { Pill, Table, initials, type Column } from '@extraschool/ui'
import type { ReactNode } from 'react'

import { ROLE_LABELS, isRole } from '../auth/roles'
import type { AccountAction } from './AccountAction'
import { RowMenu } from './RowMenu'

interface Props {
  users: readonly UserDetail[]
  /** The signed-in administrator, whose own row offers no Disable or Remove. */
  meId: string
  onOpen: (user: UserDetail) => void
  onAction: (user: UserDetail, action: AccountAction) => void
  empty: ReactNode
}

/**
 * A colour per person, the same every time, so a familiar face is found by
 * its colour before its name is read. From the id, not the name: renaming
 * somebody should not repaint them.
 */
const TONES = ['brand', 'green', 'honey', 'mint', 'plain'] as const

export function avatarTone(id: string): (typeof TONES)[number] {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return TONES[hash % TONES.length] ?? 'plain'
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
    if (grant.evaluation_id) return `${label} (one evaluation)`
    // Not one of the four given here: say where it comes from.
    return grant.role === 'examiner' ? 'Examiner (desktop app)' : label
  })
}

export function UserTable({ users, meId, onOpen, onAction, empty }: Props) {
  const columns: Column<UserDetail>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (user) => (
        <div className="es-person">
          <span className="es-person__avatar" data-tone={avatarTone(user.id)} aria-hidden="true">
            {initials(user.name)}
          </span>
          <span className="es-person__who">
            <span className="es-person__name">{user.name}</span>
            <span className="es-person__email">{user.email}</span>
          </span>
        </div>
      ),
    },
    {
      key: 'roles',
      header: 'Role',
      render: (user) => {
        const names = roleNames(user)
        // An account with no grant can sign in and do nothing, which is a
        // state worth seeing rather than an empty cell that reads as a
        // rendering bug.
        if (names.length === 0) return <span className="es-muted">No roles yet</span>
        return <span className="es-person__roles">{names.join(', ')}</span>
      },
    },
    {
      key: 'status',
      header: 'Status',
      width: '120px',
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
      key: 'created_at',
      header: 'Added',
      width: '130px',
      render: (user) => <span className="es-muted">{WHEN.format(new Date(user.created_at))}</span>,
    },
    {
      key: 'last_login_at',
      header: 'Last seen',
      width: '130px',
      render: (user) => <span className="es-person__seen">{lastSeen(user.last_login_at)}</span>,
    },
    {
      key: 'action',
      header: <span className="es-person__actionHead">Action</span>,
      width: '76px',
      render: (user) => (
        <RowMenu
          label={`Actions for ${user.name}`}
          items={[
            { label: 'Edit details and roles', onSelect: () => onOpen(user) },
            // The API refuses all of these on your own account; offering
            // them and letting the request fail would only teach distrust.
            ...(user.id === meId
              ? []
              : [
                  user.is_active
                    ? { label: 'Disable', onSelect: () => onAction(user, 'disable') }
                    : { label: 'Enable', onSelect: () => onAction(user, 'enable') },
                  { label: 'Remove', danger: true, onSelect: () => onAction(user, 'remove') },
                ]),
          ]}
        />
      ),
    },
  ]

  return (
    <Table
      caption="People with portal accounts"
      columns={columns}
      rows={users}
      rowKey={(user) => user.id}
      onRowClick={onOpen}
      empty={empty}
    />
  )
}
