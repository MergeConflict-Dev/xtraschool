import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Card, Input, Select, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'

import { errorCode, errorMessage } from '../api/client'
import { useCreateWord } from './useWords'

/**
 * A level 2 word is read out with its meaning, so one without a meaning
 * cannot be used in a round. The API enforces it; saying so here saves the
 * round trip and puts the message beside the field that caused it.
 */
const schema = z
  .object({
    word: z.string().trim().min(1, 'Type the word.').max(100),
    meaning: z.string().trim().max(500),
    level: z.enum(['1', '2']),
    scope: z.enum(['both', 'national', 'state']),
  })
  .refine((fields) => fields.level !== '2' || fields.meaning.length > 0, {
    message: 'A level 2 word is read out with its meaning, so it needs one.',
    path: ['meaning'],
  })

type Fields = z.infer<typeof schema>

const EMPTY: Fields = { word: '', meaning: '', level: '1', scope: 'both' }

/** DESIGN.md 3.11: word, meaning, level optional, scope. */
export function AddWord() {
  const create = useCreateWord()
  const [failure, setFailure] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    reset,
    setFocus,
    formState: { errors },
  } = useForm<Fields>({ resolver: zodResolver(schema), defaultValues: EMPTY })

  const onSubmit = handleSubmit(async (fields) => {
    setFailure(null)
    try {
      await create.mutateAsync({
        word: fields.word,
        meaning: fields.meaning || null,
        level: Number(fields.level),
        scope: fields.scope,
      })
      toast.success(`Added ${fields.word}.`)
      // Keep the level and scope: words are added in runs of the same kind,
      // and resetting them means re-choosing both on every single word.
      reset({ ...EMPTY, level: fields.level, scope: fields.scope })
      setFocus('word')
    } catch (error) {
      setFailure(addFailure(error, fields.word))
    }
  })

  return (
    <Card title="Add a word">
      <form className="es-addword" onSubmit={(event) => void onSubmit(event)} noValidate>
        {failure && (
          <p className="es-signin__failure es-addword__failure" role="alert">
            {failure}
          </p>
        )}

        <div className="es-addword__grid">
          <Input
            label="Word"
            placeholder="atlas"
            autoComplete="off"
            spellCheck={false}
            error={errors.word?.message}
            fieldClassName="es-addword__word"
            {...register('word')}
          />

          <Input
            label="Meaning"
            placeholder="a book of maps"
            autoComplete="off"
            hint="Required for level 2."
            error={errors.meaning?.message}
            fieldClassName="es-addword__meaning"
            {...register('meaning')}
          />

          <Select label="Level" fieldClassName="es-addword__level" {...register('level')}>
            <option value="1">Level 1</option>
            <option value="2">Level 2</option>
          </Select>

          <Select label="Scope" fieldClassName="es-addword__scope" {...register('scope')}>
            <option value="both">Both</option>
            <option value="national">National</option>
            <option value="state">State</option>
          </Select>

          <div className="es-addword__action">
            <Button type="submit" variant="primary" size="lg" loading={create.isPending}>
              Add word
            </Button>
          </div>
        </div>
      </form>
    </Card>
  )
}

function addFailure(error: unknown, word: string): string {
  if (errorCode(error) === 'conflict') {
    return `“${word}” is already on the list. Search for it to edit the one that is there.`
  }
  return errorMessage(error, 'Could not add that word. Try again.')
}
