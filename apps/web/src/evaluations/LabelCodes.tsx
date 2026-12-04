import type { LabelStudentOut } from '@extraschool/api-client'
import { Card, SlideOver } from '@extraschool/ui'
import { useState, type ReactNode } from 'react'

import { errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import {
  LABEL_STUDENT_PAGE_SIZE,
  labelReprintUrl,
  useLabelStudents,
  type LabelChoice,
} from './useEvaluations'

const N = new Intl.NumberFormat('en-IN')

/**
 * The codes themselves, for the students the selection above would print.
 *
 * A coordinator rings to say a sticker is missing, or a scan came back as
 * "unknown": this is where someone finds that child, sees the code that is
 * on their label, and prints just that one again. The list follows the
 * choices above, so it is always "what this PDF holds", in its order.
 */
export function LabelCodes({
  evaluationId,
  choice,
  mayPrint,
  filters,
}: {
  evaluationId: string
  choice: LabelChoice
  mayPrint: boolean
  /** State, school and coordinator: the same choice the PDF above prints. */
  filters: ReactNode
}) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [opened, setOpened] = useState<LabelStudentOut | null>(null)
  // A new selection starts at its first page, as a new search does.
  const [seen, setSeen] = useState(choice)
  if (
    seen.state !== choice.state ||
    seen.school !== choice.school ||
    seen.coordinator !== choice.coordinator
  ) {
    setSeen(choice)
    setPage(1)
  }

  const list = useLabelStudents(evaluationId, choice, q, page)
  const rows = list.data?.data ?? []
  const total = list.data?.meta?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / LABEL_STUDENT_PAGE_SIZE))
  const first = total === 0 ? 0 : (page - 1) * LABEL_STUDENT_PAGE_SIZE + 1
  const last = Math.min(page * LABEL_STUDENT_PAGE_SIZE, total)

  return (
    <>
      <Card flush className="es-stu es-codes">
        <div className="es-codesHead">
          <h2>
            Students and their codes
            {!list.isPending && <span className="es-codesHead__count">{N.format(total)}</span>}
          </h2>
        </div>
        {/* The same row as on Students. The three choices are also what the
            PDF above prints; the search only narrows this list. */}
        <div className="es-stuFilters es-codes__filters">
          <div className="es-stuFilters__search">
            <SearchBox
              value={q}
              onSearch={(value) => {
                setQ(value)
                setPage(1)
              }}
              placeholder="Search by name, reg no or school"
            />
          </div>
          {filters}
        </div>

        {list.isError ? (
          <p className="es-notice es-people__notice" role="alert">
            {errorMessage(list.error, 'The students could not be loaded.')}
          </p>
        ) : list.isPending ? (
          <p className="es-tiles__empty es-muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">
            {q ? `Nobody matches “${q}” in this selection.` : 'Nobody in this selection.'}
          </p>
        ) : (
          <div className="es-table-scroll" aria-busy={list.isFetching}>
            <table className="es-stuTable es-codes__table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Student</th>
                  <th scope="col">Class</th>
                  <th scope="col">School</th>
                  <th scope="col">Coordinator</th>
                  <th scope="col">
                    <span className="es-sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <button
                        type="button"
                        className="es-codesThumb"
                        onClick={() => setOpened(row)}
                        aria-label={`Show ${row.name}'s code`}
                      >
                        <img src={row.qr} alt="" width={32} height={32} />
                      </button>
                    </td>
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
                    </td>
                    <td className="es-stuTable__actions">
                      <button type="button" className="es-codesView" onClick={() => setOpened(row)}>
                        View
                      </button>
                      {mayPrint && (
                        <a
                          className="es-stuAction"
                          href={labelReprintUrl(evaluationId, row.reg_no)}
                          download
                          aria-label={`Print ${row.name}'s label`}
                        >
                          <PrinterIcon />
                          Print label
                        </a>
                      )}
                    </td>
                  </tr>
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
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                className="es-stuPager__btn"
                disabled={page >= pageCount}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </div>
          </nav>
        )}
      </Card>

      <SlideOver
        open={opened !== null}
        onClose={() => setOpened(null)}
        title={opened?.name ?? ''}
        description={opened ? `${opened.reg_no} · Class ${opened.class_label}` : undefined}
        footer={
          opened &&
          mayPrint && (
            <a
              className="es-btn es-btn--primary"
              href={labelReprintUrl(evaluationId, opened.reg_no)}
              download
            >
              Print this label
            </a>
          )
        }
      >
        {opened && (
          <div className="es-codes__detail">
            <img
              className="es-codes__big"
              src={opened.qr}
              alt={`QR code for ${opened.reg_no} ${opened.name}`}
            />
            <dl className="es-codes__facts">
              <dt>School</dt>
              <dd>{opened.school}</dd>
              <dt>State</dt>
              <dd>{opened.state}</dd>
              <dt>Coordinator</dt>
              <dd>{opened.coordinator ?? '—'}</dd>
            </dl>
            <p className="es-muted">
              The same code as the printed sticker. A phone&apos;s camera reads it as the REG NO,
              name, class, school, state and coordinator.
            </p>
          </div>
        )}
      </SlideOver>
    </>
  )
}

function PrinterIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  )
}
