import type { MasterReportOut, MasterRowOut, MasterSampleOut } from '@extraschool/api-client'
import { Button, Pill, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'

import { errorCode, errorMessage } from '../api/client'
import { FilePick } from '../filters/FilePick'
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
  const [applying, setApplying] = useState(false)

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
    setApplying(true)
    try {
      const response = await upload.mutateAsync({ file, sheet: preview.sheet, dryRun: false })
      toast.success(summarise(response.data))
      close()
    } catch (error) {
      setFailure(uploadFailure(error))
    } finally {
      setApplying(false)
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
          <Button variant="ghost" onClick={close} disabled={applying}>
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

        <FilePick
          label="Student master file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          file={file}
          onFile={(chosen) => void check(chosen, null)}
          disabled={upload.isPending}
          title="Choose the student master"
          hint="An Excel workbook (.xlsx) or a CSV, up to 10 MB. Drop it here or choose it."
        />

        {upload.isPending && !preview && (
          <Working
            title="Reading the file…"
            detail="Every row is checked against the contest. A few thousand students take a few seconds."
          />
        )}

        {applying && preview && (
          <Working
            title={`Adding ${N.format(willChange)} ${students(willChange)}…`}
            detail="Their records and folders are being created. Keep this panel open until it finishes."
          />
        )}

        {preview && (
          <div className="es-import__result" aria-busy={applying || undefined}>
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
                  These students are skipped, so a file named with their register number will not
                  find them. Fix the rows and upload the file again; the rest is not affected.
                </p>
                <RowList rows={problems} truncated={preview.rows_truncated} />
              </>
            )}

            {(preview.sample ?? []).length > 0 && (
              <Sample
                rows={preview.sample ?? []}
                kept={preview.added + preview.updated + preview.unchanged}
              />
            )}

            {warnings.length > 0 && (
              <>
                <h3 className="es-import__heading">Imported with a warning</h3>
                <RowList rows={warnings} truncated={false} />
              </>
            )}
          </div>
        )}
      </div>
    </SlideOver>
  )
}

const N = new Intl.NumberFormat('en-IN')

/** A wait the person can see: what is happening, and roughly how long. */
function Working({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="es-import__working" role="status">
      <span className="es-import__spinner" aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <span className="es-import__workingDetail">{detail}</span>
      </span>
    </div>
  )
}

const DOES: Record<
  MasterSampleOut['action'],
  { label: string; tone: 'success' | 'accent' | 'neutral' }
> = {
  added: { label: 'New', tone: 'success' },
  updated: { label: 'Update', tone: 'accent' },
  unchanged: { label: 'Same', tone: 'neutral' },
  rejected: { label: 'Skipped', tone: 'neutral' },
}

/**
 * The first students as they will be stored, so a sheet read the wrong way
 * round -- schools in the name column, a class that did not parse -- shows
 * before it is applied rather than after.
 */
function Sample({ rows, kept }: { rows: MasterSampleOut[]; kept: number }) {
  const coordinators = rows.some((row) => row.coordinator)
  return (
    <>
      <h3 className="es-import__heading">
        {kept > rows.length
          ? `The first ${rows.length} of ${N.format(kept)} students`
          : `The ${rows.length === 1 ? 'student' : `${rows.length} students`} in this sheet`}
      </h3>
      <div className="es-import__sampleScroll">
        <table className="es-import__sample">
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">REG NO</th>
              <th scope="col">Name</th>
              <th scope="col">Class</th>
              <th scope="col">School</th>
              <th scope="col">State</th>
              {coordinators && <th scope="col">Coordinator</th>}
              <th scope="col">
                <span className="es-sr-only">What happens</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.row}-${row.reg_no}`}>
                <td className="es-mono es-muted">{row.row}</td>
                <td className="es-mono">{row.reg_no}</td>
                <td className="es-import__sampleName">{row.name}</td>
                <td>{row.class_label}</td>
                <td>{row.school}</td>
                <td>{row.state}</td>
                {coordinators && <td>{row.coordinator ?? '—'}</td>}
                <td>
                  <Pill tone={DOES[row.action].tone}>{DOES[row.action].label}</Pill>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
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
