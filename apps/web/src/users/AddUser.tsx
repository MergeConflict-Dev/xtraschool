import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { errorMessage } from '../api/client'
import type { PortalRole } from '../auth/roles'
import { z } from '../zod'
import { RolePicker } from './RolePicker'
import { useCreateUser } from './useUsers'

const schema = z.object({
  name: z.string().trim().min(1, 'Type their name.').max(120),
  email: z.email('Type a working email address.'),
})

type Fields = z.infer<typeof schema>

const EMPTY: Fields = { name: '', email: '' }

/**
 * PT-002's "Add user" drawer.
 *
 * There is no password field, and that is deliberate rather than
 * unfinished: the API creates the account with no password at all and
 * emails a reset link (PT-001). A password an administrator invents is one
 * that two people know, is read aloud over a telephone, and is never
 * rotated. The form says so, because an administrator who expects to be
 * handed a password will otherwise go looking for one.
 */
export function AddUser({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateUser()
  const [roles, setRoles] = useState<PortalRole[]>([])
  const [failure, setFailure] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<Fields>({ resolver: zodResolver(schema), defaultValues: EMPTY })

  function close() {
    setFailure(null)
    setRoles([])
    reset(EMPTY)
    onClose()
  }

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      await create.mutateAsync({
        name: fields.name,
        email: fields.email,
        grants: roles.map((role) => ({ role })),
      })
      toast.success(`Invited ${fields.email}.`)
      close()
    } catch (error) {
      // The API's own sentence is better than anything written here: it
      // knows whether the address is taken, and says to search for the
      // existing account rather than make a second one.
      setFailure(errorMessage(error, 'Could not create that account. Try again.'))
    }
  })

  return (
    <SlideOver
      open={open}
      onClose={close}
      title="Add someone"
      description="They choose their own password from a link we email them."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={create.isPending}
            onClick={() => void onSubmit()}
          >
            Send invitation
          </Button>
        </>
      }
    >
      <form className="es-form" onSubmit={(event) => void onSubmit(event)} noValidate>
        {failure && (
          <p className="es-signin__failure" role="alert">
            {failure}
          </p>
        )}

        <Input label="Name" autoComplete="off" error={errors.name?.message} {...register('name')} />

        <Input
          label="Email"
          type="email"
          autoComplete="off"
          hint="The invitation goes here, and this is what they sign in with."
          error={errors.email?.message}
          {...register('email')}
        />

        {/* Allowed to be empty. An account with no role can sign in and do
            nothing, which is a reasonable thing to create on purpose -- the
            roles arrive when somebody decides what this person does. */}
        <RolePicker value={roles} onChange={setRoles} disabled={create.isPending} />
      </form>
    </SlideOver>
  )
}
