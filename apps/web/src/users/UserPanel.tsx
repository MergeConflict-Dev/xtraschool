import type { UserDetail } from '@extraschool/api-client'
import { Button, ConfirmModal, Input, Pill, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ROLE_LABELS, isRole, type Role } from '../auth/roles'
import { z } from '../zod'
import { RolePicker } from './RolePicker'
import {
  useDevices,
  useDisableUser,
  useEnableUser,
  useRemoveUser,
  useRevokeDevice,
  useSetGrants,
  useUpdateUser,
} from './useUsers'

const schema = z.object({
  name: z.string().trim().min(1, 'Type their name.').max(120),
  email: z.email('Type a working email address.'),
})

type Fields = z.infer<typeof schema>

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * The roles held globally, which is all this screen can edit.
 *
 * `isRole` rather than trusting the type: the client's Role union is
 * generated from the API's enum, so a role added on the server and not yet
 * regenerated here would arrive as a string this screen cannot render.
 */
function globalRoles(user: UserDetail): Role[] {
  return (user.grants ?? [])
    .filter((grant) => !grant.evaluation_id && isRole(grant.role))
    .map((grant) => grant.role)
}

/** Grants tied to one evaluation, which belong to that evaluation's screen. */
function scopedLabels(user: UserDetail): string[] {
  return (user.grants ?? [])
    .filter((grant) => grant.evaluation_id)
    .map((grant) => (isRole(grant.role) ? ROLE_LABELS[grant.role] : grant.role))
}

type Pending = 'disable' | 'enable' | 'remove' | null

/**
 * One person: their details, their roles, their laptops, and the three
 * things that can be done to the account.
 *
 * Name, email and roles save separately because they are separate requests
 * on the API -- PATCH /users/{id} and PUT /users/{id}/grants -- and pairing
 * them behind one button would mean a half-applied save whenever the second
 * call failed, with no way to say which half.
 */
export function UserPanel({ user, onClose }: { user: UserDetail | null; onClose: () => void }) {
  const me = useCurrentSession()
  const update = useUpdateUser()
  const setGrants = useSetGrants()
  const disable = useDisableUser()
  const enable = useEnableUser()
  const remove = useRemoveUser()

  const [roles, setRoles] = useState<Role[]>([])
  const [knownUser, setKnownUser] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    // `values`, not `defaultValues`: the panel stays mounted between rows so
    // it can animate shut, and defaultValues are read once -- opening a
    // second person would show the first one's name.
    ...(user ? { values: { name: user.name, email: user.email } } : {}),
  })

  // Reset the role checkboxes when a different person is opened. Adjusted
  // during render rather than in an effect, the same shape useDebounced
  // uses: an effect paints the previous person's roles first.
  if (user && user.id !== knownUser) {
    setKnownUser(user.id)
    setRoles(globalRoles(user))
    setFailure(null)
  }

  const isSelf = user?.id === me.user.id
  const rolesChanged =
    user !== null &&
    (roles.length !== globalRoles(user).length ||
      roles.some((role) => !globalRoles(user).includes(role)))

  const saveDetails = handleSubmit(async (fields) => {
    if (!user) return
    setFailure(null)

    const patch: { name?: string; email?: string } = {}
    if (fields.name !== user.name) patch.name = fields.name
    if (fields.email !== user.email) patch.email = fields.email
    if (Object.keys(patch).length === 0) return

    try {
      await update.mutateAsync({ id: user.id, patch })
      toast.success('Saved.')
    } catch (error) {
      setFailure(errorMessage(error, 'Could not save that change. Try again.'))
    }
  })

  async function saveRoles() {
    if (!user) return
    setFailure(null)
    try {
      // The scoped grants are sent back untouched. PUT replaces the whole
      // set, so leaving them out would quietly revoke every role somebody
      // holds on an individual evaluation.
      const scoped = (user.grants ?? []).filter((grant) => grant.evaluation_id)
      await setGrants.mutateAsync({
        id: user.id,
        grants: [...roles.map((role) => ({ role })), ...scoped],
      })
      toast.success('Roles updated.')
    } catch (error) {
      setFailure(errorMessage(error, 'Could not change those roles. Try again.'))
    }
  }

  async function act(action: Exclude<Pending, null>) {
    if (!user) return
    setFailure(null)
    try {
      if (action === 'disable') await disable.mutateAsync(user)
      if (action === 'enable') await enable.mutateAsync(user)
      if (action === 'remove') await remove.mutateAsync(user)
      toast.success(
        action === 'remove' ? `Removed ${user.name}.` : `${user.name} is now ${action}d.`,
      )
      setPending(null)
      if (action === 'remove') onClose()
    } catch (error) {
      setPending(null)
      // The API refuses the last administrator and refuses self-service, and
      // its sentences name the person and say what to do instead.
      setFailure(errorMessage(error, 'That could not be done. Try again.'))
    }
  }

  return (
    <>
      <SlideOver
        open={user !== null}
        onClose={onClose}
        title={user ? user.name : 'User'}
        description={user?.email}
        footer={
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      >
        {user && (
          <div className="es-userPanel">
            {failure && (
              <p className="es-signin__failure" role="alert">
                {failure}
              </p>
            )}

            <section>
              <h3 className="es-panelHeading">Details</h3>
              <form className="es-form" onSubmit={(event) => void saveDetails(event)} noValidate>
                <Input label="Name" error={errors.name?.message} {...register('name')} />
                <Input
                  label="Email"
                  type="email"
                  hint="Changing this changes what they sign in with."
                  error={errors.email?.message}
                  {...register('email')}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={!isDirty}
                  loading={update.isPending}
                >
                  Save details
                </Button>
              </form>
            </section>

            <section>
              <h3 className="es-panelHeading">Roles</h3>
              {isSelf ? (
                <p className="es-muted">
                  These are your own roles. Another administrator has to change them — an
                  administrator who demotes themselves by accident cannot undo it.
                </p>
              ) : (
                <>
                  <RolePicker
                    value={roles}
                    onChange={setRoles}
                    scoped={scopedLabels(user)}
                    disabled={setGrants.isPending}
                  />
                  <Button
                    variant="secondary"
                    disabled={!rolesChanged}
                    loading={setGrants.isPending}
                    onClick={() => void saveRoles()}
                  >
                    Save roles
                  </Button>
                </>
              )}
            </section>

            <Devices userId={user.id} />

            <section>
              <h3 className="es-panelHeading">Account</h3>
              <dl className="es-facts">
                <div>
                  <dt>Status</dt>
                  <dd>
                    {user.is_active ? (
                      <Pill tone="success" dot>
                        Active
                      </Pill>
                    ) : (
                      <Pill tone="danger" dot>
                        Disabled
                      </Pill>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Added</dt>
                  <dd>{WHEN.format(new Date(user.created_at))}</dd>
                </div>
                <div>
                  <dt>Last seen</dt>
                  <dd>
                    {user.last_login_at ? WHEN.format(new Date(user.last_login_at)) : 'Never'}
                  </dd>
                </div>
                {user.must_change_password && (
                  <div>
                    <dt>Password</dt>
                    <dd>Not set yet — they have an invitation to follow.</dd>
                  </div>
                )}
              </dl>

              {isSelf ? (
                <p className="es-muted">
                  You cannot disable or remove your own account. Ask another administrator.
                </p>
              ) : (
                <div className="es-panelActions">
                  {user.is_active ? (
                    <Button variant="secondary" onClick={() => setPending('disable')}>
                      Disable
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={() => setPending('enable')}>
                      Enable
                    </Button>
                  )}
                  <Button variant="danger" onClick={() => setPending('remove')}>
                    Remove
                  </Button>
                </div>
              )}
            </section>
          </div>
        )}
      </SlideOver>

      <ConfirmModal
        open={pending !== null}
        onCancel={() => setPending(null)}
        onConfirm={() => void act(pending ?? 'disable')}
        destructive={pending === 'remove'}
        loading={disable.isPending || enable.isPending || remove.isPending}
        title={
          pending === 'remove'
            ? `Remove ${user?.name ?? 'this person'}?`
            : pending === 'disable'
              ? `Disable ${user?.name ?? 'this person'}?`
              : `Enable ${user?.name ?? 'this person'}?`
        }
        confirmLabel={
          pending === 'remove' ? 'Remove' : pending === 'disable' ? 'Disable' : 'Enable'
        }
        message={
          pending === 'remove'
            ? 'Their account is closed and they can no longer sign in. The record is kept so that anything they did keeps their name on it, and the email address becomes free for a new account.'
            : pending === 'disable'
              ? 'They cannot sign in until somebody enables the account again. Nothing they have done is affected.'
              : 'They can sign in again with the password they already had.'
        }
      />
    </>
  )
}

/**
 * The laptops an examiner has signed in on.
 *
 * Only examiners have any, so an empty list is the normal case for everyone
 * else and says so rather than showing a heading over nothing.
 */
function Devices({ userId }: { userId: string }) {
  const devices = useDevices(userId)
  const revoke = useRevokeDevice()
  const rows = devices.data?.data ?? []

  if (devices.isPending || rows.length === 0) return null

  return (
    <section>
      <h3 className="es-panelHeading">Examiner laptops</h3>
      <ul className="es-devices">
        {rows.map((device) => (
          <li key={device.id}>
            <span className="es-stack">
              <span>{device.name}</span>
              <span className="es-stack__sub">
                {device.platform} · last used {WHEN.format(new Date(device.last_seen_at))}
              </span>
            </span>
            {device.revoked_at ? (
              <Pill tone="neutral">Revoked</Pill>
            ) : (
              <Button
                variant="ghost"
                loading={revoke.isPending}
                onClick={() => void revoke.mutateAsync({ userId, deviceId: device.id })}
              >
                Revoke
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
