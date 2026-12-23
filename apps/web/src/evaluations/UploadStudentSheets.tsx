import type { StudentUploadOut } from '@extraschool/api-client'
import { Button, Pill, SlideOver, toast } from '@extraschool/ui'
import { useEffect, useMemo, useState } from 'react'

import { errorMessage } from '../api/client'
import { FilePick } from '../filters/FilePick'
import { useUploadStudentSheets } from './useEvaluations'

export interface UploadFor {
  id: string
  name: string
  reg_no: string
  class_label: string
  school: string
  /** Submissions the student already has. */
  entries: number
}

const SEEN_LABEL: Record<StudentUploadOut['pages'][number]['seen'], string> = {
  this_student: 'Their label',
  other_student: 'Someone else’s label',
  unknown_student: 'A REG NO not in the master',
  foreign: 'Not one of our codes',
  no_code: 'No label',
}

const SEEN_TONE = {
  this_student: 'success',
  other_student: 'danger',
  unknown_student: 'warning',
  foreign: 'warning',
  no_code: 'neutral',
} as const

/**
 * One student's sheets, sent from their row: a late sheet, a phone photo,
 * a re-scan.
 *
 * The person has already said whose it is by choosing the row; the label
 * is read as a check on that. When it disagrees -- someone else's label, a
 * REG NO nobody has, no label at all -- nothing is kept and the panel says
 * what was read, with the choice to assign it to this student anyway.
 */
export function UploadStudentSheets({
  evaluationId,
  module,
  student,
  onClose,
}: {
  evaluationId: string
  module: 'drawing' | 'handwriting'
  student: UploadFor | null
  onClose: () => void
}) {
  const upload = useUploadStudentSheets(evaluationId)
  const [file, setFile] = useState<File | null>(null)
  const [checked, setChecked] = useState<StudentUploadOut | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  // A photo is shown beside the warning, so the person can see whose it is.
  const preview = useMemo(
    () => (file?.type.startsWith('image/') ? URL.createObjectURL(file) : null),
    [file],
  )
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview)
    },
    [preview],
  )

  function close() {
    setFile(null)
    setChecked(null)
    setFailure(null)
    onClose()
  }

  async function send(chosen: File, override: boolean) {
    if (!student) return
    setFailure(null)
    try {
      const response = await upload.mutateAsync({ studentId: student.id, file: chosen, override })
      const result = response.data
      if (!result.saved) {
        setChecked(result)
        return
      }
      const pages = result.pages.length
      toast.success(
        `${pages} ${pages === 1 ? 'page' : 'pages'} saved for ${student.name}` +
          (override ? ', assigned by hand.' : '.') +
          (result.duplicate ? ' They now have two; choose one in Reconcile.' : ''),
      )
      close()
    } catch (error) {
      setFailure(errorMessage(error, 'The upload failed. Try again.'))
    }
  }

  function choose(chosen: File | null) {
    setFile(chosen)
    setChecked(null)
    if (chosen) void send(chosen, false)
  }

  const open = student !== null
  return (
    <SlideOver
      open={open}
      onClose={close}
      title={student ? `Upload for ${student.name}` : 'Upload'}
      description={
        student ? `${student.reg_no} · Class ${student.class_label} · ${student.school}` : undefined
      }
      footer={
        checked ? (
          <>
            <Button variant="ghost" onClick={() => choose(null)}>
              Choose another file
            </Button>
            <Button
              variant="danger"
              loading={upload.isPending}
              onClick={() => file && void send(file, true)}
            >
              Assign to {student?.name ?? 'this student'} anyway
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
        )
      }
    >
      <div className="es-import es-oneUpload">
        {student && student.entries > 0 && (
          <p className="es-import__note">
            {student.name} already has{' '}
            {student.entries === 1 ? 'a sheet' : `${student.entries} sheets`}. This one is kept as
            well, and Reconcile asks which to keep.
          </p>
        )}

        {failure && (
          <p className="es-signin__failure" role="alert">
            {failure}
          </p>
        )}

        {!checked && (
          <div className="es-import__pick">
            <FilePick
              label="Sheet to upload"
              accept=".pdf,application/pdf,image/jpeg,image/png,image/webp"
              file={file}
              onFile={choose}
              disabled={upload.isPending}
              title={module === 'drawing' ? 'Choose the drawing' : 'Choose their sheets'}
              hint="A PDF or a photo. Drop it here or choose it."
            />
            <p className="es-muted es-oneUpload__hint">
              {module === 'drawing'
                ? 'The drawing: one page, as a PDF or a photo (JPEG or PNG), up to 10 MB.'
                : 'Their sheets with the labelled one first: a PDF of up to 12 pages, or a photo, up to 10 MB.'}{' '}
              The QR label is read to check it is theirs.
            </p>
          </div>
        )}

        {upload.isPending && !checked && (
          <p className="es-import__busy" aria-live="polite">
            Reading the label…
          </p>
        )}

        {checked && (
          <>
            <div className="es-oneUpload__warning" role="alert">
              <strong>The label does not match.</strong>
              <span>{checked.warning}</span>
            </div>

            <div className="es-oneUpload__body">
              {preview && (
                <img
                  className="es-oneUpload__preview"
                  src={preview}
                  alt={`${file?.name ?? 'The photo'}`}
                />
              )}
              <div>
                <h3 className="es-import__heading">What was read in {file?.name}</h3>
                <ul className="es-oneUpload__pages">
                  {checked.pages.map((page) => (
                    <li key={page.number}>
                      <span className="es-oneUpload__page">Page {page.number}</span>
                      <Pill tone={SEEN_TONE[page.seen]}>{SEEN_LABEL[page.seen]}</Pill>
                      {page.reg_no && (
                        <span className="es-mono">
                          {page.reg_no}
                          {page.other_name ? ` · ${page.other_name}` : ''}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="es-import__note">
                  Assigning it anyway saves it as {student?.name}&apos;s submission. Human check
                  shows that a person placed it, and what the label said.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </SlideOver>
  )
}
