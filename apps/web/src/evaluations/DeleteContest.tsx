import type { EvaluationOut } from '@extraschool/api-client'
import { Button, ConfirmModal, toast } from '@extraschool/ui'
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'

import { errorMessage } from '../api/client'
import { useDeleteEvaluation } from './useEvaluations'

/**
 * An admin's way to delete a contest outright: its students, sheets, marks
 * and files go with it, and there is no undo. Archive is the everyday way
 * to put a contest out of the way; this is for one made by mistake.
 *
 * So the confirm asks for the contest's name to be typed, and the button
 * stays held until it matches. The API refuses anybody but a global admin,
 * and refuses while the contest is being marked.
 */
export function DeleteContest({ contest }: { contest: EvaluationOut }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const remove = useDeleteEvaluation()
  const navigate = useNavigate()
  const inputId = useId()
  const matches = typed.trim() === contest.name.trim()

  function close() {
    setOpen(false)
    setTyped('')
  }

  async function confirm() {
    if (!matches) return
    try {
      await remove.mutateAsync(contest.id)
      toast.success(`${contest.name} was deleted.`)
      void navigate(`/evaluations/${contest.module}`, { replace: true })
    } catch (error) {
      toast.error(errorMessage(error, 'The contest could not be deleted. Try again.'))
      close()
    }
  }

  return (
    <>
      <Button variant="ghost" className="es-deleteContest" onClick={() => setOpen(true)}>
        Delete
      </Button>

      <ConfirmModal
        open={open}
        onCancel={close}
        onConfirm={() => void confirm()}
        loading={remove.isPending}
        destructive
        confirmDisabled={!matches}
        title={`Delete ${contest.name}?`}
        message={
          <>
            Its students, scanned sheets, marks and reports are deleted with it, for good. To keep
            the results but put the contest out of the way, archive it instead.
            <label className="es-deleteContest__label" htmlFor={inputId}>
              Type <strong>{contest.name}</strong> to confirm
            </label>
            <input
              id={inputId}
              className="es-input es-deleteContest__input"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </>
        }
        confirmLabel="Delete contest"
      />
    </>
  )
}
