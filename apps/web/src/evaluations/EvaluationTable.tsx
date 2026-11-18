import type { EvaluationOut } from '@extraschool/api-client'
import { Card, Pill, Table, type Column } from '@extraschool/ui'
import type { ReactNode } from 'react'

interface Props {
  evaluations: readonly EvaluationOut[]
  onOpen: (evaluation: EvaluationOut) => void
  onTogglePin: (evaluation: EvaluationOut) => void
  empty: ReactNode
  footer?: ReactNode
}

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export const MODULE_LABEL: Record<string, string> = {
  handwriting: 'Handwriting',
  drawing: 'Drawing',
}

export const STATUS_TONE = {
  open: 'success',
  finalised: 'accent',
  archived: 'neutral',
} as const

export const STATUS_LABEL = {
  open: 'Open',
  finalised: 'Finalised',
  archived: 'Archived',
} as const

/**
 * DESIGN.md 3.3 asks for nine columns. Five of them are missing here, and
 * each is missing for the same reason: there is nothing to put in it.
 *
 *   states, students   the student master (PT-006)
 *   uploaded           entries (PT-012)
 *   confirmed          the human check (PT-024)
 *   last activity      entries, marks or the audit log (SH-015)
 *
 * A column of zeroes would be worse than an absent one. "0 students" is a
 * claim about a contest; an absent column is a claim about the product, and
 * only the second one is true today. They go in when their tables land.
 */
export function EvaluationTable({ evaluations, onOpen, onTogglePin, empty, footer }: Props) {
  const columns: Column<EvaluationOut>[] = [
    {
      key: 'pin',
      header: <span className="es-sr-only">Pinned</span>,
      width: '44px',
      render: (evaluation) => (
        <button
          type="button"
          className="es-pin"
          aria-pressed={evaluation.pinned}
          aria-label={evaluation.pinned ? `Unpin ${evaluation.name}` : `Pin ${evaluation.name}`}
          onClick={(event) => {
            // The row opens the contest; the star must not.
            event.stopPropagation()
            onTogglePin(evaluation)
          }}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <path
              d="M8 1.6l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
              fill={evaluation.pinned ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ),
    },
    {
      key: 'name',
      header: 'Evaluation',
      sortable: true,
      render: (evaluation) => (
        <div className="es-stack">
          <span>{evaluation.name}</span>
          {/* The theme is the drawing brief, and the only place a word like
              "village" appears -- which is how people refer to a contest. */}
          <span className="es-stack__sub">
            {evaluation.theme ?? `Added ${WHEN.format(new Date(evaluation.created_at))}`}
          </span>
        </div>
      ),
    },
    {
      key: 'module',
      header: 'Module',
      width: '130px',
      render: (evaluation) => <Pill>{MODULE_LABEL[evaluation.module] ?? evaluation.module}</Pill>,
    },
    {
      key: 'year',
      header: 'Year',
      numeric: true,
      width: '80px',
      sortable: true,
      render: (evaluation) => evaluation.year,
    },
    {
      key: 'status',
      header: 'Status',
      width: '130px',
      render: (evaluation) => (
        <Pill tone={STATUS_TONE[evaluation.status] ?? 'neutral'} dot>
          {STATUS_LABEL[evaluation.status] ?? evaluation.status}
        </Pill>
      ),
    },
  ]

  return (
    <Card flush>
      <Table
        caption="Evaluations"
        columns={columns}
        rows={evaluations}
        rowKey={(evaluation) => evaluation.id}
        onRowClick={onOpen}
        empty={empty}
      />
      {evaluations.length > 0 && footer && (
        <div className="es-tableFoot">
          <span>{footer}</span>
        </div>
      )}
    </Card>
  )
}
