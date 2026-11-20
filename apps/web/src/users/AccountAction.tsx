import type { UserDetail } from '@extraschool/api-client'
import { ConfirmModal, toast } from '@extraschool/ui'

import { errorMessage } from '../api/client'
import { useDisableUser, useEnableUser, useRemoveUser } from './useUsers'

export type AccountAction = 'disable' | 'enable' | 'remove'

const MESSAGE: Record<AccountAction, string> = {
  remove:
    'Their account is closed and they can no longer sign in. The record is kept so that anything they did keeps their name on it, and the email address becomes free for a new account.',
  disable:
    'They cannot sign in until somebody enables the account again. Nothing they have done is affected.',
  enable: 'They can sign in again with the password they already had.',
}

const VERB: Record<AccountAction, string> = {
  remove: 'Remove',
  disable: 'Disable',
  enable: 'Enable',
}

/**
 * The confirmation for the three things that can be done to an account.
 *
 * One component, because two places ask for it -- the row's ⋮ menu and the
 * person's panel -- and the wording of what each one does must not drift
 * between them.
 */
export function AccountActionConfirm({
  user,
  action,
  onCancel,
  onDone,
  onError,
}: {
  user: UserDetail | null
  action: AccountAction | null
  onCancel: () => void
  onDone: (action: AccountAction) => void
  /** The API refuses the last administrator; its sentence says why. */
  onError: (message: string) => void
}) {
  const disable = useDisableUser()
  const enable = useEnableUser()
  const remove = useRemoveUser()

  async function act() {
    if (!user || !action) return
    try {
      if (action === 'disable') await disable.mutateAsync(user)
      if (action === 'enable') await enable.mutateAsync(user)
      if (action === 'remove') await remove.mutateAsync(user)
      toast.success(
        action === 'remove' ? `Removed ${user.name}.` : `${user.name} is now ${action}d.`,
      )
      onDone(action)
    } catch (error) {
      onCancel()
      onError(errorMessage(error, 'That could not be done. Try again.'))
    }
  }

  const name = user?.name ?? 'this person'
  const verb = VERB[action ?? 'disable']

  return (
    <ConfirmModal
      open={user !== null && action !== null}
      onCancel={onCancel}
      onConfirm={() => void act()}
      destructive={action === 'remove'}
      loading={disable.isPending || enable.isPending || remove.isPending}
      title={`${verb} ${name}?`}
      confirmLabel={verb}
      message={MESSAGE[action ?? 'disable']}
    />
  )
}
