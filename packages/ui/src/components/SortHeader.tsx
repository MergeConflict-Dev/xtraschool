import type { ReactNode, ThHTMLAttributes } from 'react'

import { cx } from '../internal/cx'
import type { SortDirection } from './Table'

export interface SortState {
  key: string
  direction: SortDirection
}

export interface SortHeaderProps extends Omit<ThHTMLAttributes<HTMLTableCellElement>, 'onClick'> {
  /** The sort this header asks for. */
  sortKey: string
  /** What the table is sorted by now; this header shows an arrow when it is it. */
  sort: SortState
  onSort: (key: string) => void
  children: ReactNode
}

/**
 * A column header that sorts its column, for tables laid out by hand.
 *
 * The same control `Table` draws for a sortable column: a button inside the
 * `<th>`, so it is reachable by keyboard, and `aria-sort` on the cell so a
 * screen reader says which way the column runs.
 */
export function SortHeader({
  sortKey,
  sort,
  onSort,
  children,
  className,
  ...rest
}: SortHeaderProps) {
  const sorted = sort.key === sortKey
  return (
    <th
      scope="col"
      aria-sort={sorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
      className={cx('es-sortTh', className)}
      {...rest}
    >
      <button
        type="button"
        className="es-table__sort"
        data-sorted={sorted || undefined}
        onClick={() => onSort(sortKey)}
      >
        {children}
        <span className="es-table__sort-arrow" aria-hidden="true">
          {sorted ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  )
}

/**
 * The sort after a header click: the same column turns round; another
 * column starts the way it reads best -- names A to Z, marks highest first.
 */
export function nextSort(current: SortState, key: string, first: SortDirection = 'asc'): SortState {
  if (current.key === key) {
    return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  }
  return { key, direction: first }
}
