import type { StudentRowOut } from '@extraschool/api-client'
import { Button, Card, Pager, Pill } from '@extraschool/ui'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { SearchBox } from '../filters/SearchBox'
import { ContestPage } from '../evaluations/ContestPage'
import { UploadMaster } from '../evaluations/UploadMaster'
import { UploadStudentSheets, type UploadFor } from '../evaluations/UploadStudentSheets'
import {
  STATUSES,
  STATUS_LABEL,
  STUDENT_PAGE_SIZE,
  STUDENT_SORTS,
  studentsCsvUrl,
  useReconcile,
  useStudentFilters,
  useStudents,
  type StudentSort,
} from '../evaluations/useReconcile'

const N = new Intl.NumberFormat('en-IN')

/**
 * PT-007. The student master, and whether each child's sheet has arrived.
 *
 * Reconcile's "missing" numbers open this page filtered, and the filtered
 * list downloads as a CSV for whoever has to chase it.
 */
export function EvaluationStudents() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const [uploading, setUploading] = useState(false)
  const [uploadFor, setUploadFor] = useState<UploadFor | null>(null)
  const { filters } = useStudentFilters()
  const mayUpload = role === 'admin' || role === 'organiser' || role === 'evaluator'

  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Students"
      title="Students"
      lede="Everyone in the master, and whose sheets have arrived."
      actions={
        <>
          <a className="es-btn" href={studentsCsvUrl(evaluationId, filters)} download>
            Download CSV
          </a>
          {mayUpload && (
            <Button variant="primary" onClick={() => setUploading(true)}>
              Upload student master
            </Button>
          )}
        </>
      }
    >
      {(contest) => (
        <>
          <Body
            evaluationId={evaluationId}
            onUpload={mayUpload && contest.status === 'open' ? setUploadFor : null}
          />
          {mayUpload && contest.status === 'open' && (
            <UploadStudentSheets
              evaluationId={evaluationId}
              module={contest.module}
              student={uploadFor}
              onClose={() => setUploadFor(null)}
            />
          )}
          {mayUpload && contest.status === 'open' && (
            <UploadMaster
              evaluationId={evaluationId}
              open={uploading}
              onClose={() => setUploading(false)}
            />
          )}
        </>
      )}
    </ContestPage>
  )
}

function Body({
  evaluationId,
  onUpload,
}: {
  evaluationId: string
  /** Null when this person, or this contest, takes no uploads. */
  onUpload: ((student: UploadFor) => void) | null
}) {
  const { filters, setFilter, reset } = useStudentFilters()
  const summary = useReconcile(evaluationId).data?.data
  const list = useStudents(evaluationId, filters)
  const rows = list.data?.data ?? []
  const total = list.data?.meta?.total ?? 0
  const filtered =
    filters.q !== '' ||
    filters.state !== null ||
    filters.school !== null ||
    filters.coordinator !== null ||
    filters.status !== null

  const states = [...new Set((summary?.by_school ?? []).map((r) => r.state))]
  const schools = (summary?.by_school ?? []).filter(
    (r) => filters.state === null || r.state === filters.state,
  )
  const coordinators = summary?.by_coordinator ?? []
  const counts = summary && {
    received: summary.received,
    missing: summary.missing,
    duplicate: summary.duplicates,
  }

  return (
    <>
      <div className="es-tabs" role="tablist" aria-label="Sheet status">
        <button
          type="button"
          role="tab"
          aria-selected={filters.status === null}
          className="es-tabs__tab"
          onClick={() => setFilter({ status: null })}
        >
          All
          {summary && <span className="es-tabs__count">{N.format(summary.students)}</span>}
        </button>
        {STATUSES.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={filters.status === status}
            className="es-tabs__tab"
            onClick={() => setFilter({ status })}
          >
            {STATUS_LABEL[status]}
            {counts && (
              <span
                className="es-tabs__count"
                data-warn={(status !== 'received' && counts[status] > 0) || undefined}
              >
                {N.format(counts[status])}
              </span>
            )}
          </button>
        ))}
      </div>

      <Card flush className="es-people">
        <div className="es-people__head">
          <h2 className="es-people__title">
            Students
            {!list.isPending && <span className="es-people__count">{N.format(total)}</span>}
          </h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={filters.q}
                onSearch={(value) => setFilter({ q: value })}
                placeholder="Name, REG NO or school"
              />
            </div>
            <Choose
              label="State"
              value={filters.state ?? ''}
              onChange={(value) => setFilter({ state: value || null })}
              options={[['', 'Every state'], ...states.map((s): [string, string] => [s, s])]}
            />
            <Choose
              label="School"
              value={filters.school ?? ''}
              onChange={(value) => setFilter({ school: value || null })}
              options={[
                ['', 'Every school'],
                ...schools.map((r): [string, string] => [r.school, r.school]),
              ]}
            />
            <Choose
              label="Coordinator"
              value={filters.coordinator ?? '\u0000'}
              onChange={(value) => setFilter({ coordinator: value === '\u0000' ? null : value })}
              options={[
                ['\u0000', 'Every coordinator'],
                ...[...new Set(coordinators.map((r) => r.coordinator ?? ''))].map(
                  (c): [string, string] => [c, c || 'No coordinator'],
                ),
              ]}
            />
            <Choose
              label="Sort"
              value={filters.sort}
              onChange={(value) => setFilter({ sort: value as StudentSort })}
              options={STUDENT_SORTS.map((s): [string, string] => [s.value, s.label])}
            />
          </div>
        </div>

        {list.isError ? (
          <p className="es-notice es-people__notice" role="alert">
            {errorMessage(list.error, 'The students could not be loaded.')}
          </p>
        ) : list.isPending ? (
          <p className="es-tiles__empty es-muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">
            {filtered ? (
              <>
                Nobody matches.{' '}
                <button type="button" className="es-linkBtn" onClick={reset}>
                  Clear the filters
                </button>
              </>
            ) : (
              'No students yet. Upload the student master to start.'
            )}
          </p>
        ) : (
          <div className="es-table-scroll">
            <table className="es-runs es-studentsTable">
              <thead>
                <tr>
                  <th scope="col">REG NO</th>
                  <th scope="col">Name</th>
                  <th scope="col">Class</th>
                  <th scope="col">School</th>
                  <th scope="col">Coordinator</th>
                  <th scope="col">Sheet</th>
                  {onUpload && (
                    <th scope="col">
                      <span className="es-sr-only">Upload</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <Row key={row.id} evaluationId={evaluationId} row={row} onUpload={onUpload} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {total > STUDENT_PAGE_SIZE && (
        <Pager
          page={filters.page}
          pageSize={STUDENT_PAGE_SIZE}
          total={total}
          itemLabel="students"
          onPageChange={(page) => setFilter({ page })}
        />
      )}
    </>
  )
}

function Row({
  evaluationId,
  row,
  onUpload,
}: {
  evaluationId: string
  row: StudentRowOut
  onUpload: ((student: UploadFor) => void) | null
}) {
  const toEntries = `/evaluations/${evaluationId}/entries?q=${encodeURIComponent(row.reg_no)}`
  return (
    <tr>
      <td className="es-mono">{row.reg_no}</td>
      <td className="es-studentsTable__name">{row.name}</td>
      <td>{row.class_label}</td>
      <td>
        <span className="es-studentsTable__school">{row.school}</span>
        <span className="es-muted es-studentsTable__state">{row.state}</span>
      </td>
      <td>
        {row.coordinator ?? <span className="es-muted">—</span>}
        {row.coordinator_mobile && (
          <span className="es-muted es-mono es-studentsTable__state">{row.coordinator_mobile}</span>
        )}
      </td>
      <td>
        {row.entries === 0 ? (
          <Pill tone="warning">Missing</Pill>
        ) : row.entries === 1 ? (
          <Link to={toEntries} className="es-studentsTable__link">
            <Pill tone="success">Received</Pill>
          </Link>
        ) : (
          <Link to={toEntries} className="es-studentsTable__link">
            <Pill tone="danger">{row.entries} — duplicate</Pill>
          </Link>
        )}
      </td>
      {onUpload && (
        <td className="es-studentsTable__action">
          <Button
            size="sm"
            variant={row.entries === 0 ? 'secondary' : 'ghost'}
            aria-label={`Upload a sheet for ${row.name}`}
            onClick={() => onUpload({ ...row, entries: row.entries })}
          >
            Upload
          </Button>
        </td>
      )}
    </tr>
  )
}

function Choose({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly (readonly [string, string])[]
}) {
  return (
    <label
      className="es-toolSelect es-toolSelect--plain"
      data-active={value !== options[0]?.[0] || undefined}
    >
      <span className="es-sr-only">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
