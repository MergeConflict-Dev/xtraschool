import type { ReactNode } from 'react'
import { cx } from '../internal/cx'

export type SortDirection = 'asc' | 'desc'

export interface Column<T> {
  key: string
  header: ReactNode
  render: (row: T) => ReactNode
  /** Right-aligned and monospaced, so digits line up down the column. */
  numeric?: boolean
  sortable?: boolean
  width?: string
}

export interface TableProps<T> {
  columns: ReadonlyArray<Column<T>>
  rows: readonly T[]
  rowKey: (row: T) => string
  /** DESIGN.md 2.4: clicking a row opens the detail slide-over. */
  onRowClick?: (row: T) => void
  sort?: { key: string; direction: SortDirection }
  onSortChange?: (key: string) => void
  empty?: ReactNode
  /**
   * Describes the table to a screen reader. Required rather than optional:
   * a table announced as "table, 7 columns" and nothing else is one a
   * screen-reader user has to explore cell by cell to identify.
   */
  caption: string
  /** Scroll inside the card past this height, keeping the header stuck. */
  maxHeight?: string
}

/**
 * DESIGN.md 2.4: in a bordered card, sticky header on --page, rows 44 px,
 * numeric columns right-aligned mono, wide tables scroll inside the card.
 *
 * Put it in a `<Card flush>`: the card supplies the border and radius, and
 * the body padding would otherwise leave the sticky header floating with a
 * gap above it.
 */
export function Table<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  sort,
  onSortChange,
  empty = 'Nothing here yet.',
  caption,
  maxHeight,
}: TableProps<T>) {
  return (
    <div className="es-table-scroll" {...(maxHeight !== undefined ? { style: { maxHeight } } : {})}>
      <table className="es-table">
        <caption className="es-sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => {
              const sorted = sort?.key === column.key
              return (
                <th
                  key={column.key}
                  // scope="col" is what lets a screen reader say "Marks,
                  // 17" when it reads a cell instead of just "17".
                  scope="col"
                  className={cx(column.numeric === true && 'es-table__num')}
                  {...(column.width !== undefined ? { style: { width: column.width } } : {})}
                  aria-sort={
                    sorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined
                  }
                >
                  {column.sortable === true && onSortChange ? (
                    <button
                      type="button"
                      className="es-table__sort"
                      onClick={() => {
                        onSortChange(column.key)
                      }}
                    >
                      {column.header}
                      <span className="es-table__sort-arrow" aria-hidden="true">
                        {sorted ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
                      </span>
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              )
            })}
          </tr>
        </thead>

        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="es-table__empty">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={rowKey(row)}
                data-clickable={onRowClick ? 'true' : undefined}
                {...(onRowClick
                  ? {
                      onClick: () => {
                        onRowClick(row)
                      },
                      // A clickable row has to be reachable without a
                      // mouse. tabIndex on the <tr> is the compromise:
                      // better would be a real control inside the first
                      // cell, which keeps the row a row -- worth doing on
                      // any table where the click is the primary action.
                      tabIndex: 0,
                      onKeyDown: (event: React.KeyboardEvent<HTMLTableRowElement>) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        // Space scrolls the page by default, which on a
                        // long table jumps you somewhere else entirely.
                        event.preventDefault()
                        onRowClick(row)
                      },
                    }
                  : {})}
              >
                {columns.map((column) => (
                  <td key={column.key} className={cx(column.numeric === true && 'es-table__num')}>
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
