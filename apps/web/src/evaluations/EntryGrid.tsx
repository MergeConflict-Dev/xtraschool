import type { TileOut } from '@extraschool/api-client'
import { Card, Pager, Pill, type PillTone } from '@extraschool/ui'

import { errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import {
  ENTRY_PAGE_SIZE,
  ENTRY_SORTS,
  KINDS,
  KIND_LABEL,
  type EntryFilters,
  type EntrySort,
  type Kind,
} from './useEntries'

const N = new Intl.NumberFormat('en-IN')

const TAG: Record<Kind, { tone: PillTone; label: string } | null> = {
  matched: null,
  duplicate: { tone: 'warning', label: 'Duplicate' },
  unknown: { tone: 'danger', label: 'Unknown student' },
  no_code: { tone: 'neutral', label: 'No label' },
}

export type Opened = { kind: 'entry' | 'sheet'; id: string }

/**
 * PT-014. The submissions as tiles, the loose pages beside them.
 *
 * Tiles rather than rows because the question at this stage is "is that
 * the right sheet?", which a thumbnail answers and a name does not.
 */
export function EntryGrid({
  filters,
  setFilter,
  counts,
  rows,
  total,
  pending,
  error,
  onOpen,
}: {
  filters: EntryFilters
  setFilter: (patch: Partial<EntryFilters>) => void
  counts: Record<Kind, number> | undefined
  rows: readonly TileOut[]
  total: number
  pending: boolean
  error: unknown
  onOpen: (opened: Opened) => void
}) {
  const all = counts ? KINDS.reduce((sum, kind) => sum + counts[kind], 0) : undefined

  return (
    <>
      <div className="es-tabs" role="tablist" aria-label="Kind of entry">
        <Segment
          selected={filters.kind === null}
          count={all}
          onClick={() => setFilter({ kind: null })}
        >
          All
        </Segment>
        {KINDS.map((kind) => (
          <Segment
            key={kind}
            selected={filters.kind === kind}
            count={counts?.[kind]}
            warn={kind !== 'matched' && (counts?.[kind] ?? 0) > 0}
            onClick={() => setFilter({ kind })}
          >
            {KIND_LABEL[kind]}
          </Segment>
        ))}
      </div>

      <Card flush className="es-people">
        <div className="es-people__head">
          <h2 className="es-people__title">
            {filters.kind ? KIND_LABEL[filters.kind] : 'Entries'}
            {!pending && <span className="es-people__count">{N.format(total)}</span>}
          </h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={filters.q}
                onSearch={(value) => setFilter({ q: value })}
                placeholder="Name, REG NO or school"
              />
            </div>
            <label className="es-toolSelect">
              <span className="es-sr-only">Sort</span>
              <svg
                className="es-toolSelect__icon"
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5M11 13V3M11 3 8.5 5.5M11 3l2.5 2.5"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <select
                value={filters.sort}
                onChange={(event) => setFilter({ sort: event.target.value as EntrySort })}
              >
                {ENTRY_SORTS.map((sort) => (
                  <option key={sort.value} value={sort.value}>
                    {sort.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {error ? (
          <p className="es-notice es-people__notice" role="alert">
            {errorMessage(error, 'The entries could not be loaded.')}
          </p>
        ) : pending ? (
          <p className="es-tiles__empty es-muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">
            {filters.q || filters.kind
              ? 'Nothing matches. Try another search or segment.'
              : 'Nothing yet. Upload a scanned bundle above and its sheets appear here as they are read.'}
          </p>
        ) : (
          <ul className="es-tiles">
            {rows.map((tile) => (
              <li key={`${tile.kind}-${tile.id}`}>
                <Tile
                  tile={tile}
                  onOpen={() =>
                    onOpen({
                      kind:
                        tile.kind === 'matched' || tile.kind === 'duplicate' ? 'entry' : 'sheet',
                      id: tile.id,
                    })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {total > ENTRY_PAGE_SIZE && (
        <Pager
          page={filters.page}
          pageSize={ENTRY_PAGE_SIZE}
          total={total}
          itemLabel="entries"
          onPageChange={(page) => setFilter({ page })}
        />
      )}
    </>
  )
}

function Segment({
  selected,
  count,
  warn = false,
  onClick,
  children,
}: {
  selected: boolean
  count: number | undefined
  warn?: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className="es-tabs__tab"
      onClick={onClick}
    >
      {children}
      {count !== undefined && (
        <span className="es-tabs__count" data-warn={warn || undefined}>
          {N.format(count)}
        </span>
      )}
    </button>
  )
}

function Tile({ tile, onOpen }: { tile: TileOut; onOpen: () => void }) {
  const tag = TAG[tile.kind as Kind]
  const loose = tile.name === null
  return (
    <button type="button" className="es-tile" onClick={onOpen}>
      <span className="es-tile__picture">
        <img src={tile.thumb_url} alt="" loading="lazy" decoding="async" />
        <span className="es-tile__tags">
          {tag && <Pill tone={tag.tone}>{tag.label}</Pill>}
          {tile.sheet_count > 1 && <Pill>{tile.sheet_count} sheets</Pill>}
        </span>
      </span>
      <span className="es-tile__text">
        <span className="es-tile__name">
          {loose ? (tile.reg_no ? `Label says ${tile.reg_no}` : 'No label found') : tile.name}
        </span>
        <span className="es-tile__meta">
          {loose
            ? `${tile.filename} · page ${tile.page_number}`
            : `${tile.reg_no ?? ''} · ${tile.class_label ?? ''}`}
        </span>
        {!loose && <span className="es-tile__meta">{tile.school}</span>}
      </span>
    </button>
  )
}
