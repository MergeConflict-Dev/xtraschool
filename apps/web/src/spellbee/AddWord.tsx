import { zodResolver } from '@hookform/resolvers/zod'
import { Button, Card, Input, Select, toast } from '@extraschool/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { errorCode, errorMessage } from '../api/client'
import { z } from '../zod'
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
    phonetic: z.string().trim().max(200),
    level: z.enum(['1', '2']),
    // A string, like the selects: an empty number input yields '' and
    // z.coerce.number() would turn that into 0, which is a valid-looking
    // class nobody chose. Parsed once, at submit.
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

// Level 1 is the default level and every Level 1 word is a state word, so
// 'state' is the only default that does not need changing on the first word
// somebody adds.
const EMPTY: Fields = {
  word: '',
  meaning: '',
  phonetic: '',
  level: '1',
  classNumber: '',
  scope: 'state',
}

/** DESIGN.md 3.11: word, meaning, level optional, class, scope.
 *
 * Class is optional here even though a word without one is never drawn into
 * a session. Making it required would block the Excel importer's own shape
 * and every word already on the list; the table shows the gap instead.
 */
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
        phonetic: fields.phonetic || null,
        level: Number(fields.level),
        class_number: fields.classNumber === '' ? null : Number(fields.classNumber),
        scope: fields.scope,
      })
      toast.success(`Added ${fields.word}.`)
      // Keep the level and scope: words are added in runs of the same kind,
      // and resetting them means re-choosing both on every single word.
      // Class is kept for the same reason as level and scope: a list is
      // typed in one class at a time.
      reset({
        ...EMPTY,
        level: fields.level,
        classNumber: fields.classNumber,
        scope: fields.scope,
      })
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

          {/* Only the national contest's first round uses this, so it is
              hinted rather than explained: an organiser filling in the state
              list should be able to skip it without wondering what it is. */}
          <Input
            label="Phonetic"
            placeholder="ˈæt.ləs"
            autoComplete="off"
            spellCheck={false}
            hint="National round 1 only."
            error={errors.phonetic?.message}
            fieldClassName="es-addword__phonetic"
            {...register('phonetic')}
          />

          <Select label="Level" fieldClassName="es-addword__level" {...register('level')}>
            <option value="1">Level 1</option>
            <option value="2">Level 2</option>
          </Select>

          <Input
            label="Class"
            placeholder="3"
            inputMode="numeric"
            autoComplete="off"
            hint="1–12. Blank means never asked."
            error={errors.classNumber?.message}
            fieldClassName="es-addword__class"
            {...register('classNumber')}
          />

          <Select label="Scope" fieldClassName="es-addword__scope" {...register('scope')}>
            <option value="state">State</option>
            <option value="national">National</option>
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
