import { cx } from '../internal/cx'

export interface PagerProps {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  /** What is being counted. "students", "words", "sheets". */
  itemLabel?: string
  className?: string
  /** Given with onPageSizeChange, a "Rows per page" choice: [25, 50, 100]. */
  pageSizes?: readonly number[]
  onPageSizeChange?: (pageSize: number) => void
}

const COUNT = new Intl.NumberFormat('en-IN')

const GAP = 'gap' as const
type Slot = number | typeof GAP

/**
 * Which page numbers to show: always the first and last, always the
 * current with one either side, a gap marker for the rest.
 *
 * Returning a fixed-length window instead would make the control's width
 * jump as you page through, which is exactly the kind of movement that
 * makes a person lose the button they were about to click.
 */
export function pageSlots(page: number, pageCount: number): Slot[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
  }

  const slots: Slot[] = [1]
  const start = Math.max(2, page - 1)
  const end = Math.min(pageCount - 1, page + 1)

  if (start > 2) slots.push(GAP)
  for (let n = start; n <= end; n += 1) slots.push(n)
  if (end < pageCount - 1) slots.push(GAP)

  slots.push(pageCount)
  return slots
}

/**
 * DESIGN.md 2.4: "< 1 2 ... n >, current page filled indigo; 'showing
 * 1-24 of 44' line; filters reset to page 1."
 *
 * Resetting to page 1 on a filter change is the caller's job -- this
 * component does not know what a filter is -- but it is the behaviour that
 * matters most: filtering while on page 6 of an unfiltered list otherwise
 * lands on an empty page, which reads as "no results" when there are
 * plenty.
 *
 * The summary line is not decoration either. On a filtered list it is the
 * only place the result count appears.
 */
export function Pager({
  page,
  pageSize,
  total,
  onPageChange,
  itemLabel = 'results',
  className,
  pageSizes,
  onPageSizeChange,
}: PagerProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, page), pageCount)
  const first = total === 0 ? 0 : (current - 1) * pageSize + 1
  const last = Math.min(current * pageSize, total)

  return (
    <nav className={cx('es-pager', className)} aria-label="Pagination">
      <p className="es-pager__summary">
        {total === 0
          ? `No ${itemLabel}`
          : `Showing ${COUNT.format(first)}–${COUNT.format(last)} of ${COUNT.format(total)} ${itemLabel}`}
      </p>

      {pageSizes && onPageSizeChange ? (
        <label className="es-pager__size">
          <span>Rows per page</span>
          <select
            className="es-select es-select--sm"
            value={pageSize}
            onChange={(event) => {
              onPageSizeChange(Number(event.target.value))
            }}
          >
            {pageSizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="es-pager__pages">
        <button
          type="button"
          className="es-pager__btn"
          onClick={() => {
            onPageChange(current - 1)
          }}
          disabled={current <= 1}
          aria-label="Previous page"
        >
          ‹
        </button>

        {pageSlots(current, pageCount).map((slot, index) =>
          slot === GAP ? (
            // Not a button: there is no page to go to, and making it
            // focusable puts a dead stop in the middle of the tab order.
            <span key={`gap-${String(index)}`} className="es-pager__gap" aria-hidden="true">
              …
            </span>
          ) : (
            <button
              key={slot}
              type="button"
              className="es-pager__btn"
              onClick={() => {
                onPageChange(slot)
              }}
              aria-current={slot === current ? 'page' : undefined}
              aria-label={`Page ${String(slot)}`}
            >
              {slot}
            </button>
          ),
        )}

        <button
          type="button"
          className="es-pager__btn"
          onClick={() => {
            onPageChange(current + 1)
          }}
          disabled={current >= pageCount}
          aria-label="Next page"
        >
          ›
        </button>
      </div>
    </nav>
  )
}
