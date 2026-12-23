import type { ImportReportOut, RowOutcomeOut } from '@extraschool/api-client'
import { Button, Pill, SlideOver, toast } from '@extraschool/ui'
import { useRef, useState } from 'react'

import { errorCode, errorMessage } from '../api/client'
import { FilePick } from '../filters/FilePick'
import { useImportWords } from './useWords'

/**
 * Excel import, in two steps (PT-048).
 *
 * The dry run is not an optional preview. A word list is edited by hand in a
 * spreadsheet and then uploaded, and the commonest upload is a file with one
 * bad row in three hundred. Applying it first and reporting afterwards means
 * the person finds out what happened to their list after it has happened.
 *
 * So: upload, see exactly what will change and what will be refused and why,
 * then decide. The server does the same validation twice; it is cheap, and
 * the second pass is the one that counts.
 */
export function ImportWords({ open, onClose }: { open: boolean; onClose: () => void }) {
  const importer = useImportWords()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportReportOut | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  function close() {
    setFile(null)
    setPreview(null)
    setFailure(null)
    onClose()
  }

  async function choose(chosen: File | null) {
    setFile(chosen)
    setPreview(null)
    setFailure(null)
    if (!chosen) return

    try {
      const response = await importer.mutateAsync({ file: chosen, dryRun: true })
      setPreview(response.data)
    } catch (error) {
      setFailure(importFailure(error))
    }
  }

  async function apply() {
    if (!file) return
    setFailure(null)
    try {
      const response = await importer.mutateAsync({ file, dryRun: false })
      const report = response.data
      toast.success(summarise(report))
      close()
    } catch (error) {
      setFailure(importFailure(error))
    }
  }

  const willChange = preview ? preview.added + preview.updated : 0

  return (
    <SlideOver
      open={open}
      onClose={close}
      width="wide"
      title="Upload a word list"
      description="An .xlsx file with columns for the word, its meaning, level and scope. Column order does not matter."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={importer.isPending}
            disabled={!preview || willChange === 0}
            onClick={() => void apply()}
          >
            {preview && willChange > 0 ? `Apply ${willChange} ${plural(willChange)}` : 'Apply'}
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
          <FilePick
            inputRef={input}
            label="Word list file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            file={file}
            onFile={(chosen) => void choose(chosen)}
            disabled={importer.isPending}
            title="Choose the word list"
            hint="An Excel workbook (.xlsx). Drop it here or choose it."
          />
          <p className="es-import__hint">
            Need the shape?{' '}
            <a href="/api/words/template" download>
              Download the template
            </a>
            .
          </p>
        </div>

        {importer.isPending && !preview && <p className="es-import__busy">Checking the file…</p>}

        {preview && (
          <>
            <div className="es-import__counts">
              <Count tone="success" n={preview.added} label="to add" />
              <Count tone="accent" n={preview.updated} label="to update" />
              <Count tone="neutral" n={preview.unchanged} label="unchanged" />
              <Count tone="danger" n={preview.rejected} label="rejected" />
            </div>

            {willChange === 0 && preview.rejected === 0 && (
              <p className="es-import__note">
                Every word in this file is already on the list, exactly as it is here. Nothing to
                apply.
              </p>
            )}

            {preview.rejected > 0 && (
              <>
                <h3 className="es-import__heading">Rejected rows</h3>
                <p className="es-import__note">
                  These are skipped. Everything else still applies — a bad row does not stop the
                  import.
                </p>
                <RowList rows={preview.rows.filter((row) => row.action === 'rejected')} />
              </>
            )}

            {willChange > 0 && (
              <>
                <h3 className="es-import__heading">Changes</h3>
                <RowList
                  rows={preview.rows.filter(
                    (row) => row.action === 'added' || row.action === 'updated',
                  )}
                />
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

/**
 * Capped, with the count of what is not shown.
 *
 * A spreadsheet with nine hundred rejected rows would otherwise render nine
 * hundred list items into a drawer — slow, and no more informative than the
 * first twenty, because the reason is nearly always the same one.
 */
const SHOWN = 20

function RowList({ rows }: { rows: RowOutcomeOut[] }) {
  const shown = rows.slice(0, SHOWN)
  const hidden = rows.length - shown.length

  return (
    <>
      <ul className="es-import__rows">
        {shown.map((row) => (
          <li key={`${row.row}-${row.word}`}>
            <span className="es-mono es-import__rowno">Row {row.row}</span>
            <span className="es-import__rowword">{row.word || '(blank)'}</span>
            <Pill tone={row.action === 'rejected' ? 'danger' : 'success'}>{row.action}</Pill>
            {row.reason && <span className="es-import__reason">{row.reason}</span>}
          </li>
        ))}
      </ul>
      {hidden > 0 && <p className="es-import__note">and {hidden} more.</p>}
    </>
  )
}

function plural(n: number): string {
  return n === 1 ? 'change' : 'changes'
}

function summarise(report: ImportReportOut): string {
  const parts: string[] = []
  if (report.added) parts.push(`${report.added} added`)
  if (report.updated) parts.push(`${report.updated} updated`)
  if (report.rejected) parts.push(`${report.rejected} rejected`)
  return parts.length > 0 ? parts.join(', ') + '.' : 'Nothing changed.'
}

function importFailure(error: unknown): string {
  switch (errorCode(error)) {
    case 'payload_too_large':
      return 'That file is too large. The limit is 10 MB.'
    case 'unprocessable':
    case 'validation_failed':
      return errorMessage(error, 'That file could not be read. Is it an .xlsx workbook?')
    default:
      return errorMessage(error, 'The upload failed. Try again.')
  }
}
