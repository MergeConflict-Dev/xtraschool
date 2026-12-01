import type { Module } from '@extraschool/api-client'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input, Select, SlideOver } from '@extraschool/ui'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useNavigate } from 'react-router'

import { errorMessage } from '../api/client'
import { z } from '../zod'
import { useCreateEvaluation } from './useEvaluations'

const THIS_YEAR = new Date().getFullYear()

const schema = z
  .object({
    name: z.string().trim().min(1, 'Name the contest.').max(160),
    year: z.coerce
      .number<string>()
      .int('A year is a whole number.')
      .min(2000, 'Between 2000 and 2100.')
      .max(2100, 'Between 2000 and 2100.'),
    module: z.enum(['drawing', 'handwriting']),
    theme: z.string().trim().max(200),
    description: z.string().trim().max(2000),
  })
  // The API refuses a theme on a handwriting contest. The field is hidden
  // for handwriting, but a value typed before switching would still be
  // sent, so it is dropped here rather than turned into an error.
  .transform((fields) => ({
    ...fields,
    theme: fields.module === 'drawing' && fields.theme ? fields.theme : null,
    description: fields.description || null,
  }))

type Input = z.input<typeof schema>
type Output = z.output<typeof schema>

const EMPTY: Input = {
  name: '',
  year: String(THIS_YEAR),
  module: 'drawing',
  theme: '',
  description: '',
}

/**
 * PT-005. A new contest: a name, a year, a module.
 *
 * Nothing else is asked for here, on purpose. The student master needs a
 * contest to go into, and it goes in from the contest's own page, where
 * its preview has room; the rubric (PT-017) and the access list follow the
 * same way. So Create lands on that page, which is where the next step is.
 *
 * One contest per module per year is the normal case -- "Drawing 2026",
 * then "Drawing 2027" with next year's master -- so the year is its own
 * field rather than part of the name, and the list filters on it.
 *
 * Opened from one module's list, the contest is that module's and the
 * Module field is not shown: a handwriting contest made from the drawing
 * list would vanish from the list it was made on.
 */
export function NewEvaluation({
  open,
  onClose,
  module,
}: {
  open: boolean
  onClose: () => void
  module?: Module
}) {
  const create = useCreateEvaluation()
  const navigate = useNavigate()
  const [failure, setFailure] = useState<string | null>(null)
  const empty: Input = module ? { ...EMPTY, module } : EMPTY

  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors },
  } = useForm<Input, unknown, Output>({ resolver: zodResolver(schema), defaultValues: empty })

  function close() {
    setFailure(null)
    reset(empty)
    onClose()
  }

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      const response = await create.mutateAsync(fields)
      close()
      void navigate(`/evaluations/${response.data.id}`)
    } catch (error) {
      // The API knows whether the name is taken this year, and says so.
      setFailure(errorMessage(error, 'The contest could not be created. Try again.'))
    }
  })

  const isDrawing = useWatch({ control, name: 'module' }) === 'drawing'

  return (
    <SlideOver
      open={open}
      onClose={close}
      title={
        module === 'handwriting'
          ? 'New handwriting contest'
          : module === 'drawing'
            ? 'New drawing contest'
            : 'New contest'
      }
      description="Then upload its student master from the contest's page."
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
            Create contest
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

        {!module && (
          <Select label="Module" {...register('module')}>
            <option value="drawing">Drawing</option>
            <option value="handwriting">Handwriting</option>
          </Select>
        )}

        <Input
          label="Name"
          autoComplete="off"
          hint={`What people call it, e.g. ${module === 'handwriting' ? 'Handwriting' : 'Drawing'} ${THIS_YEAR}.`}
          error={errors.name?.message}
          {...register('name')}
        />

        <Input
          label="Year"
          inputMode="numeric"
          autoComplete="off"
          hint="Each year is its own contest, with that year's students."
          error={errors.year?.message}
          {...register('year')}
        />

        {isDrawing && (
          <Input
            label="Theme"
            autoComplete="off"
            hint="Optional. The brief the children draw to, e.g. My Village."
            error={errors.theme?.message}
            {...register('theme')}
          />
        )}

        <Input
          label="Description"
          autoComplete="off"
          hint="Optional. A note for the people running it."
          error={errors.description?.message}
          {...register('description')}
        />
      </form>
    </SlideOver>
  )
}
