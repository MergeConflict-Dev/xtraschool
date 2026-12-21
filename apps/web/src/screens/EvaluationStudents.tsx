import type { StudentRowOut } from '@extraschool/api-client'
import {
  Button,
  Card,
  ConfirmModal,
  nextSort,
  SearchSelect,
  SortHeader,
  toast,
} from '@extraschool/ui'
import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { SearchBox } from '../filters/SearchBox'
import { ContestPage } from '../evaluations/ContestPage'
import { UploadMaster } from '../evaluations/UploadMaster'
import { UploadStudentSheets, type UploadFor } from '../evaluations/UploadStudentSheets'
import {
  STATUS_LABEL,
  STATUSES,
  STUDENT_PAGE_SIZE,
  studentsCsvUrl,
  type StudentSort,
  useReconcile,
  useRemoveStudents,
  useStudentFilters,
  useStudents,
} from '../evaluations/useReconcile'

const N = new Intl.NumberFormat('en-IN')

/**
 * PT-007. The student master, and whether each child's sheet has arrived.
 *
 * Reconcile's "missing" numbers open this page filtered, and the filtered
 * list downloads as a CSV for whoever has to chase it.
 *
 * Students can be taken out of the master here, one or a ticked handful
 * at a time: a child entered twice, or one who is not sitting. Only those
 * whose sheet has not arrived; a received sheet is removed first, from
 * Entries, so a drawing is never lost as a side effect.
 */
export function EvaluationStudents() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const [uploading, setUploading] = useState(false)
  const [uploadFor, setUploadFor] = useState<UploadFor | null>(null)
  const { filters } = useStudentFilters()
  const mayUpload = role === 'admin' || role === 'organiser' || role === 'evaluator'
  // Removing a child from the master is an organiser's decision, as ending a
  // contest is: an evaluator uploads and prints, and does not take anyone out.
  const mayRemove = role === 'admin' || role === 'organiser'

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
            mayRemove={mayRemove && contest.status === 'open'}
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
  mayRemove,
}: {
  evaluationId: string
  /** Null when this person, or this contest, takes no uploads. */
  onUpload: ((student: UploadFor) => void) | null
  mayRemove: boolean
}) {
  const { filters, setFilter, reset } = useStudentFilters()
  const summary = useReconcile(evaluationId).data?.data
  const list = useStudents(evaluationId, filters)
  const remove = useRemoveStudents(evaluationId)
  const rows = list.data?.data ?? []
  const total = list.data?.meta?.total ?? 0
  // Ticked students, kept across pages and filters by id, with their names
  // so the confirmation can say who goes when it is one.
  const [selected, setSelected] = useState<ReadonlyMap<string, string>>(new Map())
  const [confirming, setConfirming] = useState<ReadonlyMap<string, string> | null>(null)
  const filtered =
    filters.q !== '' ||
    filters.state !== null ||
    filters.school !== null ||
    filters.coordinator !== null ||
    filters.klass !== null ||
    filters.status !== null

  const states = [...new Set((summary?.by_school ?? []).map((r) => r.state))]
  const schools = (summary?.by_school ?? []).filter(
    (r) => filters.state === null || r.state === filters.state,
  )
  const coordinators = summary?.by_coordinator ?? []
  const classes = summary?.by_class ?? []
  const sort = { key: filters.sort, direction: filters.dir }
  const onSort = (key: string) => {
    const next = nextSort(sort, key)
    setFilter({ sort: next.key as StudentSort, dir: next.direction })
  }
  const counts = summary && {
    received: summary.received,
    missing: summary.missing,
    duplicate: summary.duplicates,
  }

  // Only a student with no sheet can go, so only they can be ticked.
  const removable = rows.filter((row) => row.entries === 0)
  const allTicked = removable.length > 0 && removable.every((row) => selected.has(row.id))
  const someTicked = removable.some((row) => selected.has(row.id))

  function toggle(row: StudentRowOut) {
    const next = new Map(selected)
    if (next.has(row.id)) next.delete(row.id)
    else next.set(row.id, row.name)
    setSelected(next)
  }

  function toggleAll() {
    const next = new Map(selected)
    for (const row of removable) {
      if (allTicked) next.delete(row.id)
      else next.set(row.id, row.name)
    }
    setSelected(next)
  }

  async function confirmRemove() {
    if (!confirming) return
    const ids = [...confirming.keys()]
    try {
      await remove.mutateAsync([...ids])
      toast.success(
        ids.length === 1
          ? `${[...confirming.values()][0] ?? 'The student'} is out of the master.`
          : `${N.format(ids.length)} students are out of the master.`,
      )
      const next = new Map(selected)
      for (const id of ids) next.delete(id)
      setSelected(next)
    } catch (error) {
      toast.error(errorMessage(error, 'The students could not be removed. Try again.'))
    } finally {
      setConfirming(null)
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / STUDENT_PAGE_SIZE))
  const first = total === 0 ? 0 : (filters.page - 1) * STUDENT_PAGE_SIZE + 1
  const last = Math.min(filters.page * STUDENT_PAGE_SIZE, total)
  const going = confirming?.size ?? 0
  const onlyName = going === 1 ? [...(confirming?.values() ?? [])][0] : undefined

  return (
    <>
      <Card flush className="es-stu">
        <div className="es-stuTabs" role="tablist" aria-label="Sheet status">
          <button
            type="button"
            role="tab"
            aria-selected={filters.status === null}
            className="es-stuTabs__tab"
            onClick={() => setFilter({ status: null })}
          >
            All
            {summary && <span className="es-stuTabs__count">{N.format(summary.students)}</span>}
          </button>
          {STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={filters.status === status}
              className="es-stuTabs__tab"
              onClick={() => setFilter({ status })}
            >
              {STATUS_LABEL[status]}
              {counts && (
                <span
                  className="es-stuTabs__count"
                  data-warn={(status !== 'received' && counts[status] > 0) || undefined}
                >
                  {N.format(counts[status])}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="es-stuFilters">
          <div className="es-stuFilters__search">
            <SearchBox
              value={filters.q}
              onSearch={(value) => setFilter({ q: value })}
              placeholder="Search by name, reg no or school"
            />
          </div>
          <Choose
            label="State"
            search="Search states"
            value={filters.state ?? ''}
            onChange={(value) => setFilter({ state: value || null })}
            options={[['', 'All states'], ...states.map((s): [string, string] => [s, s])]}
          />
          <Choose
            label="School"
            search="Search schools"
            value={filters.school ?? ''}
            onChange={(value) => setFilter({ school: value || null })}
            options={[
              ['', 'All schools'],
              ...schools.map((r): [string, string] => [r.school, r.school]),
            ]}
          />
          <Choose
            label="Coordinator"
            search="Search coordinators"
            value={filters.coordinator ?? NONE}
            onChange={(value) => setFilter({ coordinator: value === NONE ? null : value })}
            options={[
              [NONE, 'All coordinators'],
              ...[...new Set(coordinators.map((r) => r.coordinator ?? ''))].map(
                (c): [string, string] => [c, c || 'No coordinator'],
              ),
            ]}
          />
          <Choose
            label="Class"
            search="Search classes"
            value={filters.klass === null ? '' : String(filters.klass)}
            onChange={(value) => setFilter({ klass: value === '' ? null : Number(value) })}
            options={[
              ['', 'All classes'],
              ...classes.map((c): [string, string] => [String(c.key), c.name]),
            ]}
          />
        </div>

        {mayRemove && selected.size > 0 && (
          <div className="es-stuSelection">
            <p role="status">
              <strong>
                {N.format(selected.size)} {selected.size === 1 ? 'student' : 'students'} selected
              </strong>
              <button
                type="button"
                className="es-stuSelection__clear"
                onClick={() => setSelected(new Map())}
              >
                Clear
              </button>
            </p>
            <button
              type="button"
              className="es-stuSelection__remove"
              onClick={() => setConfirming(new Map(selected))}
            >
              <TrashIcon />
              Remove {N.format(selected.size)} {selected.size === 1 ? 'student' : 'students'}
            </button>
          </div>
        )}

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
          <div className="es-table-scroll" aria-busy={list.isFetching}>
            <table className="es-stuTable">
              <thead>
                <tr>
                  {mayRemove && (
                    <th scope="col" className="es-stuTable__tick">
                      <HeaderTick
                        checked={allTicked}
                        mixed={someTicked && !allTicked}
                        disabled={removable.length === 0}
                        onChange={toggleAll}
                      />
                    </th>
                  )}
                  <SortHeader sortKey="name" sort={sort} onSort={onSort}>
                    Student
                  </SortHeader>
                  <SortHeader sortKey="class" sort={sort} onSort={onSort}>
                    Class
                  </SortHeader>
                  <SortHeader sortKey="school" sort={sort} onSort={onSort}>
                    School
                  </SortHeader>
                  <SortHeader sortKey="coordinator" sort={sort} onSort={onSort}>
                    Coordinator
                  </SortHeader>
                  <SortHeader sortKey="sheet" sort={sort} onSort={onSort}>
                    Sheet
                  </SortHeader>
                  {(onUpload !== null || mayRemove) && (
                    <th scope="col">
                      <span className="es-sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <Row
                    key={row.id}
                    evaluationId={evaluationId}
                    row={row}
                    onUpload={onUpload}
                    ticked={selected.has(row.id)}
                    onTick={mayRemove ? () => toggle(row) : null}
                    onRemove={mayRemove ? () => setConfirming(new Map([[row.id, row.name]])) : null}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {total > 0 && (
          <nav className="es-stuPager" aria-label="Pagination">
            <p>
              {N.format(first)} to {N.format(last)} of {N.format(total)} students
            </p>
            <div>
              <button
                type="button"
                className="es-stuPager__btn"
                disabled={filters.page <= 1}
                onClick={() => setFilter({ page: filters.page - 1 })}
              >
                Previous
              </button>
              <button
                type="button"
                className="es-stuPager__btn"
                disabled={filters.page >= pageCount}
                onClick={() => setFilter({ page: filters.page + 1 })}
              >
                Next
              </button>
            </div>
          </nav>
        )}
      </Card>

      <ConfirmModal
        open={confirming !== null}
        onCancel={() => setConfirming(null)}
        onConfirm={() => void confirmRemove()}
        loading={remove.isPending}
        destructive
        title={onlyName ? `Remove ${onlyName}?` : `Remove ${N.format(going)} students?`}
        message={
          <>
            {going === 1 ? 'This student comes' : 'These students come'} out of this contest&apos;s
            student master. Uploading the master again brings them back. A student whose sheet has
            arrived cannot be removed until that sheet is removed, from Entries.
          </>
        }
        confirmLabel={going === 1 ? 'Remove student' : `Remove ${N.format(going)} students`}
      />
    </>
  )
}

/** The coordinator select's "anyone" value: "" already means "no coordinator". */
const NONE = '\u0000'

function Row({
  evaluationId,
  row,
  onUpload,
  ticked,
  onTick,
  onRemove,
}: {
  evaluationId: string
  row: StudentRowOut
  onUpload: ((student: UploadFor) => void) | null
  ticked: boolean
  /** Null when this person cannot remove students. */
  onTick: (() => void) | null
  onRemove: (() => void) | null
}) {
  const toEntries = `/evaluations/${evaluationId}/entries?q=${encodeURIComponent(row.reg_no)}`
  const hasSheet = row.entries > 0
  const why = 'Their sheet has arrived. Remove it from Entries first.'
  return (
    <tr data-selected={ticked || undefined}>
      {onTick && (
        <td className="es-stuTable__tick">
          <input
            type="checkbox"
            checked={ticked}
            onChange={onTick}
            disabled={hasSheet}
            aria-label={`Select ${row.name}`}
            title={hasSheet ? why : undefined}
          />
        </td>
      )}
      <td>
        <span className="es-stuTable__name">{row.name}</span>
        <span className="es-stuTable__sub es-mono">{row.reg_no}</span>
      </td>
      <td className="es-stuTable__class">{row.class_label}</td>
      <td>
        <span className="es-stuTable__main">{row.school}</span>
        <span className="es-stuTable__sub">{row.state}</span>
      </td>
      <td>
        {row.coordinator ? (
          <span className="es-stuTable__main">{row.coordinator}</span>
        ) : (
          <span className="es-muted">—</span>
        )}
        {row.coordinator_mobile && (
          <span className="es-stuTable__sub es-mono">{row.coordinator_mobile}</span>
        )}
      </td>
      <td>
        {row.entries === 0 ? (
          <span className="es-stuSheet" data-tone="missing">
            Not received
          </span>
        ) : row.entries === 1 ? (
          <Link to={toEntries} className="es-stuSheet" data-tone="received">
            Received
          </Link>
        ) : (
          <Link to={toEntries} className="es-stuSheet" data-tone="duplicate">
            {row.entries} — duplicate
          </Link>
        )}
      </td>
      {(onUpload !== null || onRemove !== null) && (
        <td className="es-stuTable__actions">
          {onUpload && (
            <button
              type="button"
              className="es-stuAction"
              aria-label={`Upload a sheet for ${row.name}`}
              onClick={() => onUpload({ ...row, entries: row.entries })}
            >
              <UploadIcon />
              Upload
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="es-stuAction es-stuAction--danger"
              aria-label={`Remove ${row.name}`}
              title={hasSheet ? why : 'Remove from the master'}
              disabled={hasSheet}
              onClick={onRemove}
            >
              <TrashIcon />
            </button>
          )}
        </td>
      )}
    </tr>
  )
}

/** Select every removable student on this page; "mixed" when some are. */
function HeaderTick({
  checked,
  mixed,
  disabled,
  onChange,
}: {
  checked: boolean
  mixed: boolean
  disabled: boolean
  onChange: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed
  }, [mixed])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      aria-label="Select every student on this page whose sheet has not arrived"
    />
  )
}

function UploadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function Choose({
  label,
  value,
  onChange,
  options,
  search,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly (readonly [string, string])[]
  /** The search box's placeholder, for a list long enough to have one. */
  search?: string
}) {
  return (
    <SearchSelect
      label={label}
      labelHidden
      value={value}
      onChange={onChange}
      options={options.map(([v, text]) => ({ value: v, label: text }))}
      searchPlaceholder={search ?? `Search ${label.toLowerCase()}`}
      fieldClassName="es-choose"
    />
  )
}
