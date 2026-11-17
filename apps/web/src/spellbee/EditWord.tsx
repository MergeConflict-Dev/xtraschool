import type { WordOut } from '@extraschool/api-client'
import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Input, Select, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { errorCode, errorMessage } from '../api/client'
import { z } from '../zod'
import { useUpdateWord } from './useWords'

const schema = z
  .object({
    word: z.string().trim().min(1, 'Type the word.').max(100),
    meaning: z.string().trim().max(500),
    phonetic: z.string().trim().max(200),
    level: z.enum(['1', '2']),
    classNumber: z
      .string()
      .trim()
      .refine((value) => value === '' || /^\d+$/.test(value), 'Use a whole number.')
      .refine(
        (value) => value === '' || (Number(value) >= 1 && Number(value) <= 12),
        'Class must be between 1 and 12.',
      ),
    scope: z.enum(['national', 'state']),
  })
  .refine((fields) => fields.level !== '2' || fields.meaning.length > 0, {
    message: 'A level 2 word is read out with its meaning, so it needs one.',
    path: ['meaning'],
  })
  .refine(
    (fields) => fields.level !== '1' || fields.scope !== 'national' || fields.phonetic.length > 0,
    {
      // The national first round plays nothing: the transcription is what
      // the student reads. The API refuses it too -- this is here so the
      // answer arrives before the form is sent, beside the field at fault.
      message: 'A national level 1 word is read, not played, so it needs a pronunciation.',
      path: ['phonetic'],
    },
  )

type Fields = z.infer<typeof schema>

function valuesOf(word: WordOut): Fields {
  return {
    word: word.word,
    meaning: word.meaning ?? '',
    phonetic: word.phonetic ?? '',
    level: String(word.level) as '1' | '2',
    classNumber: word.class_number == null ? '' : String(word.class_number),
    scope: word.scope,
  }
}

/**
 * DESIGN.md 2.4: clicking a row opens the detail slide-over.
 *
 * Only changed fields are sent. `WordPatch` has `extra="forbid"` and the
 * version trigger bumps on any UPDATE, so sending the whole row would tell
 * every examiner to re-download a word nobody edited.
 */
export function EditWord({ word, onClose }: { word: WordOut | null; onClose: () => void }) {
  const update = useUpdateWord()
  // Keyed by word id rather than cleared by an effect: a failure belongs
  // to the word it happened on, so opening a different row simply stops
  // matching and the message goes with it.
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Fields>({
    resolver: zodResolver(schema),
    // `values`, not `defaultValues`: the slide-over stays mounted between
    // rows, and defaultValues are read once. Opening a second word would
    // show the first one's text.
    ...(word ? { values: valuesOf(word) } : {}),
  })

  const onSubmit = handleSubmit(async (fields) => {
    if (!word) return
    setFailure(null)

    const before = valuesOf(word)
    const patch: Record<string, string | number | null> = {}
    if (fields.word !== before.word) patch.word = fields.word
    if (fields.meaning !== before.meaning) patch.meaning = fields.meaning || null
    if (fields.phonetic !== before.phonetic) patch.phonetic = fields.phonetic || null
    if (fields.level !== before.level) patch.level = Number(fields.level)
    if (fields.classNumber !== before.classNumber) {
      // '' clears it, which is a real edit: it takes the word back out of
      // every session until somebody gives it a class again.
      patch.class_number = fields.classNumber === '' ? null : Number(fields.classNumber)
    }
    if (fields.scope !== before.scope) patch.scope = fields.scope

    if (Object.keys(patch).length === 0) {
      onClose()
      return
    }

    try {
      await update.mutateAsync({ id: word.id, patch })
      toast.success(`Saved ${fields.word}.`)
      reset(fields)
      onClose()
    } catch (error) {
      setFailure({ id: word.id, message: editFailure(error, fields.word) })
    }
  })

  return (
    <SlideOver
      open={word !== null}
      onClose={onClose}
      title={word ? `Edit ${word.word}` : 'Edit word'}
      description="Changes reach the examiner app at its next sync."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={update.isPending}
            disabled={!isDirty}
            onClick={() => void onSubmit()}
          >
            Save changes
          </Button>
        </>
      }
    >
      <form className="es-editword" onSubmit={(event) => void onSubmit(event)} noValidate>
        {failure && word && failure.id === word.id && (
          <p className="es-signin__failure" role="alert">
            {failure.message}
          </p>
        )}

        <Input
          label="Word"
          autoComplete="off"
          spellCheck={false}
          error={errors.word?.message}
          {...register('word')}
        />

        <Input
          label="Meaning"
          autoComplete="off"
          hint="Required for level 2. Clearing it removes the meaning."
          error={errors.meaning?.message}
          {...register('meaning')}
        />

        <Input
          label="Phonetic"
          autoComplete="off"
          spellCheck={false}
          hint="National round 1 only. Shown instead of playing the word."
          error={errors.phonetic?.message}
          {...register('phonetic')}
        />

        <Select label="Level" {...register('level')}>
          <option value="1">Level 1</option>
          <option value="2">Level 2</option>
        </Select>

        <Input
          label="Class"
          placeholder="3"
          inputMode="numeric"
          autoComplete="off"
          hint="1–12. Blank means the word is never asked."
          error={errors.classNumber?.message}
          {...register('classNumber')}
        />

        <Select label="Scope" {...register('scope')}>
          <option value="state">State</option>
          <option value="national">National</option>
        </Select>

        {word && (
          <dl className="es-meta">
            <div>
              <dt>Added</dt>
              <dd>{new Date(word.created_at).toLocaleString('en-IN')}</dd>
            </div>
            <div>
              <dt>Last edited</dt>
              <dd>{new Date(word.updated_at).toLocaleString('en-IN')}</dd>
            </div>
            <div>
              <dt>Sync version</dt>
              <dd className="es-mono">{word.version}</dd>
            </div>
          </dl>
        )}
      </form>
    </SlideOver>
  )
}

function editFailure(error: unknown, word: string): string {
  if (errorCode(error) === 'conflict') {
    return `Another word is already spelled “${word}”.`
  }
  return errorMessage(error, 'Could not save that change. Try again.')
}
