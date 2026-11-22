import type { MasterReportOut, MasterRowOut } from '@extraschool/api-client'
import { Button, Pill, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'

import { errorCode, errorMessage } from '../api/client'
import { Pick } from '../filters/Pick'
import { useUploadMaster } from './useEvaluations'

/**
 * The client's student master, in two steps (PT-006).
 *
 * The same shape as the word list import: choose the file, read exactly
 * what it will do, then apply. Here the preview matters more, because a
 * master is one workbook with a sheet per module, and the wrong sheet is
 * a valid file full of the wrong children. So the preview names the sheet
 * it read and offers the others, and changing it previews again.
 */
export function UploadMaster({
  evaluationId,
  open,
  onClose,
}: {
  evaluationId: string
  open: boolean
  onClose: () => void
}) {
  const upload = useUploadMaster(evaluationId)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<MasterReportOut | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  function close() {
    setFile(null)
    setPreview(null)
    setFailure(null)
    onClose()
  }

  async function check(chosen: File | null, sheet: string | null) {
    setFile(chosen)
    setPreview(null)
    setFailure(null)
    if (!chosen) return
    try {
      const response = await upload.mutateAsync({ file: chosen, sheet, dryRun: true })
      setPreview(response.data)
    } catch (error) {
      setFailure(uploadFailure(error))
    }
  }

  async function apply() {
    if (!file || !preview) return
    setFailure(null)
    try {
      const response = await upload.mutateAsync({ file, sheet: preview.sheet, dryRun: false })
      toast.success(summarise(response.data))
      close()
    } catch (error) {
      setFailure(uploadFailure(error))
    }
  }

  const willChange = preview ? preview.added + preview.updated : 0
  const problems = preview?.rows.filter((row) => row.action === 'rejected') ?? []
  const warnings = preview?.rows.filter((row) => row.action !== 'rejected' && row.warning) ?? []

  return (
    <SlideOver
      open={open}
      onClose={close}
      width="wide"
      title="Upload the student master"
      description="The school's Excel sheet: NAME, CLASS, SCHOOL, REG NO and STATE, with the coordinator if there is one. Students are matched on REG NO, so a corrected file can be uploaded again."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={upload.isPending}
            disabled={!preview || (willChange === 0 && preview.rematched === 0)}
            onClick={() => void apply()}
          >
            {preview && willChange > 0 ? `Apply ${willChange} ${students(willChange)}` : 'Apply'}
          </Button>
        </>
      }
    >
      <div className="es-import">
        {failure && (
          <p className="es-signin__failure" role="alert">
            {failure}
          </p>
        )}

        <div className="es-import__pick">
          <input
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(event) => void check(event.target.files?.[0] ?? null, null)}
            aria-label="Student master file"
          />
        </div>

        {upload.isPending && !preview && <p className="es-import__busy">Checking the file…</p>}

        {preview && (
          <>
            {preview.sheets.length > 1 && (
              <Pick
                label="Sheet"
                value={preview.sheet}
                choices={preview.sheets.map((name) => ({ value: name, label: name }))}
                onPick={(sheet) => void check(file, sheet)}
              />
            )}

            <div className="es-import__counts">
              <Count tone="success" n={preview.added} label="to add" />
              <Count tone="accent" n={preview.updated} label="to update" />
              <Count tone="neutral" n={preview.unchanged} label="unchanged" />
              <Count tone="danger" n={preview.rejected} label="rejected" />
            </div>

            <p className="es-import__note">
              {preview.folders_added > 0
                ? `${preview.folders_added} new ${preview.folders_added === 1 ? 'folder' : 'folders'} for the states, schools, classes and sections in this sheet.`
                : 'Every state, school, class and section in this sheet already has a folder.'}
              {preview.not_in_file > 0 &&
                ` ${preview.not_in_file} ${students(preview.not_in_file)} already in this contest ${preview.not_in_file === 1 ? 'is' : 'are'} not in this file and will be kept.`}
            </p>

            {preview.rematched > 0 && (
              <p className="es-import__note es-import__note--good">
                {preview.rematched} scanned {preview.rematched === 1 ? 'sheet was' : 'sheets were'}{' '}
                waiting as “unknown student” and will be matched to{' '}
                {preview.rematched === 1 ? 'its' : 'their'} student when this is applied.
              </p>
            )}

            {willChange === 0 && preview.rejected === 0 && (
              <p className="es-import__note">
                Every student in this sheet is already in the contest, exactly as it is here.
                Nothing to apply.
              </p>
            )}

            {problems.length > 0 && (
              <>
                <h3 className="es-import__heading">Rejected rows</h3>
                <p className="es-import__note">
                  These students are skipped and get no label. Fix the rows and upload the file
                  again; the rest is not affected.
                </p>
                <RowList rows={problems} truncated={preview.rows_truncated} />
              </>
            )}

            {warnings.length > 0 && (
              <>
                <h3 className="es-import__heading">Imported with a warning</h3>
                <RowList rows={warnings} truncated={false} />
              </>
            )}
          </>
        )}
      </div>
    </SlideOver>
  )
}

function Count({
  n,
  label,
  tone,
}: {
  n: number
  label: string
  tone: 'success' | 'accent' | 'neutral' | 'danger'
}) {
  return (
    <div className="es-import__count">
      <Pill tone={n === 0 ? 'neutral' : tone}>{n}</Pill>
      <span>{label}</span>
    </div>
  )
}

/** The first twenty: the reason is nearly always the same one. */
const SHOWN = 20

function RowList({ rows, truncated }: { rows: MasterRowOut[]; truncated: boolean }) {
  const shown = rows.slice(0, SHOWN)
  const hidden = rows.length - shown.length

  return (
    <>
      <ul className="es-import__rows">
        {shown.map((row) => (
          <li key={`${row.row}-${row.reg_no}`}>
            <span className="es-mono es-import__rowno">Row {row.row}</span>
            <span className="es-import__rowword">
              {row.reg_no || '(no REG NO)'} · {row.name || '(no name)'}
            </span>
            <Pill tone={row.action === 'rejected' ? 'danger' : 'warning'}>
              {row.action === 'rejected' ? 'rejected' : 'warning'}
            </Pill>
            <span className="es-import__reason">{row.reason ?? row.warning}</span>
          </li>
        ))}
      </ul>
      {(hidden > 0 || truncated) && (
        <p className="es-import__note">
          {truncated
            ? 'and more — fix these and upload again to see the rest.'
            : `and ${hidden} more.`}
        </p>
      )}
    </>
  )
}

function students(n: number): string {
  return n === 1 ? 'student' : 'students'
}

function summarise(report: MasterReportOut): string {
  const parts: string[] = []
  if (report.added) parts.push(`${report.added} added`)
  if (report.updated) parts.push(`${report.updated} updated`)
  if (report.rejected) parts.push(`${report.rejected} rejected`)
  if (report.rematched)
    parts.push(`${report.rematched} waiting ${report.rematched === 1 ? 'sheet' : 'sheets'} matched`)
  return parts.length > 0 ? parts.join(', ') + '.' : 'Nothing changed.'
}

function uploadFailure(error: unknown): string {
  switch (errorCode(error)) {
    case 'payload_too_large':
      return 'That file is too large. The limit is 10 MB.'
    case 'conflict':
      return errorMessage(error, 'This contest is not open, so its students cannot change.')
    default:
      return errorMessage(error, 'That file could not be read. Is it an .xlsx workbook?')
  }
}
