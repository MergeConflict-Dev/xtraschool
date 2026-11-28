import type { LabelStudentOut } from '@extraschool/api-client'
import { Card, Pager, SlideOver } from '@extraschool/ui'
import { useState } from 'react'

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
}: {
  evaluationId: string
  choice: LabelChoice
  mayPrint: boolean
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

  return (
    <>
      <Card flush className="es-people es-codes">
        <div className="es-people__head">
          <h2 className="es-people__title">
            Students and their codes
            {!list.isPending && <span className="es-people__count">{N.format(total)}</span>}
          </h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={q}
                onSearch={(value) => {
                  setQ(value)
                  setPage(1)
                }}
                placeholder="Name, REG NO or school"
              />
            </div>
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
            {q ? `Nobody matches “${q}” in this selection.` : 'Nobody in this selection.'}
          </p>
        ) : (
          <div className="es-table-scroll" aria-busy={list.isFetching}>
            <table className="es-runs es-studentsTable es-codes__table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">REG NO</th>
                  <th scope="col">Name</th>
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
                        className="es-codes__thumb"
                        onClick={() => setOpened(row)}
                        aria-label={`Show ${row.name}'s code`}
                      >
                        <img src={row.qr} alt="" width={44} height={44} />
                      </button>
                    </td>
                    <td className="es-mono">{row.reg_no}</td>
                    <td className="es-studentsTable__name">{row.name}</td>
                    <td>{row.class_label}</td>
                    <td>
                      <span className="es-studentsTable__school">{row.school}</span>
                      <span className="es-muted es-studentsTable__state">{row.state}</span>
                    </td>
                    <td>{row.coordinator ?? <span className="es-muted">—</span>}</td>
                    <td className="es-studentsTable__action">
                      <button type="button" className="es-linkBtn" onClick={() => setOpened(row)}>
                        View
                      </button>
                      {mayPrint && (
                        <a
                          className="es-linkBtn"
                          href={labelReprintUrl(evaluationId, row.reg_no)}
                          download
                          aria-label={`Print ${row.name}'s label`}
                        >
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
      </Card>

      {total > LABEL_STUDENT_PAGE_SIZE && (
        <Pager
          page={page}
          pageSize={LABEL_STUDENT_PAGE_SIZE}
          total={total}
          itemLabel="students"
          onPageChange={setPage}
        />
      )}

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
