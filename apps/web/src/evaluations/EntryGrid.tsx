import type { TileOut } from '@extraschool/api-client'
import { ConfirmModal, Pager, Pill, type PillTone, toast } from '@extraschool/ui'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { api, errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import { BATCHES_KEY, ENTRIES_KEY } from './useBatches'
import {
  ENTRY_PAGE_SIZE,
  ENTRY_SORTS,
  KINDS,
  KIND_LABEL,
  type EntryFilters,
  type EntrySort,
  type Kind,
} from './useEntries'
import { useEntryOptions } from './useEvaluate'
import { RECONCILE_KEY } from './useReconcile'

const N = new Intl.NumberFormat('en-IN')

const TAG: Record<Kind, { tone: PillTone; label: string } | null> = {
  matched: null,
  duplicate: { tone: 'warning', label: 'Duplicate' },
  unknown: { tone: 'danger', label: 'Unmatched' },
  no_code: { tone: 'neutral', label: 'No label' },
}

export type Opened = { kind: 'entry' | 'sheet'; id: string }

/** A submission is an entry; a page that found no student is a loose sheet. */
function openedOf(tile: TileOut): Opened {
  return {
    kind: tile.kind === 'matched' || tile.kind === 'duplicate' ? 'entry' : 'sheet',
    id: tile.id,
  }
}

/** The coordinator select's "everyone" value: "" already means "no coordinator". */
const EVERYONE = '\u0000'

const keyOf = (tile: TileOut) => `${tile.kind}-${tile.id}`

function titleOf(tile: TileOut): string {
  if (tile.name !== null) return tile.name
  // A student's file is named by register number: show the one it named,
  // beside its Unmatched tag.
  if (tile.match_by === 'filename') return tile.reg_no ?? tile.filename
  return tile.reg_no ? `Label says ${tile.reg_no}` : 'No label found'
}

/**
 * Remove several tiles at once: a submission goes with its sheets, a loose
 * page is thrown away -- the same two calls the detail panel makes, one per
 * tile. The lists are refreshed once at the end rather than after each, so
 * removing twenty is not twenty refetches.
 */
function useRemoveTiles(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (tiles: readonly Opened[]) => {
      let removed = 0
      try {
        for (const tile of tiles) {
          if (tile.kind === 'entry') {
            await api.evaluation.deleteEntry({ evaluationId, entryId: tile.id })
          } else {
            await api.evaluation.deleteSheet({ evaluationId, sheetId: tile.id })
          }
          removed += 1
        }
      } catch (error) {
        throw Object.assign(new Error('partial'), { removed, cause: error })
      }
      return removed
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: [...BATCHES_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: [...RECONCILE_KEY, evaluationId] })
    },
  })
}

/**
 * PT-014. The submissions as cards, the loose pages beside them.
 *
 * Cards rather than rows because the question at this stage is "is that
 * the right sheet?", which a thumbnail answers and a name does not. Whoever
 * may change entries can also tick cards and remove them together: a run
 * of blank pages or a test scan is cleared in one go, not one panel each.
 */
export function EntryGrid({
  evaluationId,
  filters,
  setFilter,
  counts,
  rows,
  total,
  pending,
  error,
  onOpen,
  mayChange,
  pagesOf,
}: {
  evaluationId: string
  filters: EntryFilters
  setFilter: (patch: Partial<EntryFilters>) => void
  counts: Record<Kind, number> | undefined
  rows: readonly TileOut[]
  total: number
  pending: boolean
  error: unknown
  onOpen: (opened: Opened) => void
  mayChange: boolean
  /** How many pages each bundle has, for "Page 3 of 7". */
  pagesOf: ReadonlyMap<string, number>
}) {
  const all = counts ? KINDS.reduce((sum, kind) => sum + counts[kind], 0) : undefined
  // Ticks are kept by key; only the ones on screen count, so a filter or a
  // page change leaves nothing selected out of sight.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState<readonly TileOut[] | null>(null)
  const remove = useRemoveTiles(evaluationId)
  const coordinators = useEntryOptions(evaluationId).data?.data.coordinators ?? []

  const selected = rows.filter((tile) => ticked.has(keyOf(tile)))
  const allTicked = rows.length > 0 && selected.length === rows.length

  const toggle = (tile: TileOut) =>
    setTicked((previous) => {
      const next = new Set(previous)
      if (next.has(keyOf(tile))) next.delete(keyOf(tile))
      else next.add(keyOf(tile))
      return next
    })

  async function removeConfirmed() {
    const tiles = confirming ?? []
    try {
      const removed = await remove.mutateAsync(tiles.map(openedOf))
      toast.success(`${N.format(removed)} ${removed === 1 ? 'entry' : 'entries'} removed.`)
      setTicked(new Set())
    } catch (failure) {
      const removed = (failure as { removed?: number }).removed ?? 0
      const cause = (failure as { cause?: unknown }).cause ?? failure
      toast.error(
        `${removed > 0 ? `${N.format(removed)} removed, then: ` : ''}${errorMessage(
          cause,
          'The entries could not be removed. Try again.',
        )}`,
      )
    } finally {
      setConfirming(null)
    }
  }

  const many = (confirming?.length ?? 0) > 1

  return (
    <>
      <div className="es-entryBar">
        <div className="es-ktabs" role="tablist" aria-label="Kind of entry">
          <Segment
            selected={filters.kind === null}
            count={all}
            onClick={() => setFilter({ kind: null })}
          >
            All
          </Segment>
          {/* "No label" only ever held pages of bundles read by QR, before
              Dec 2026: offered only while a contest still has some. */}
          {KINDS.filter((kind) => kind !== 'no_code' || (counts?.no_code ?? 0) > 0).map((kind) => (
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
        <div className="es-entryBar__tools">
          <div className="es-entryBar__search">
            <SearchBox
              value={filters.q}
              onSearch={(value) => setFilter({ q: value })}
              placeholder="Search by name, reg no or school"
            />
          </div>
          {coordinators.length > 1 && (
            <label className="es-entryBar__sort">
              <span className="es-sr-only">Coordinator</span>
              <select
                value={filters.coordinator ?? EVERYONE}
                onChange={(event) => {
                  const value = event.target.value
                  setFilter({ coordinator: value === EVERYONE ? null : value })
                }}
              >
                <option value={EVERYONE}>All coordinators</option>
                {coordinators.map((c) => (
                  <option key={c || 'none'} value={c}>
                    {c || 'No coordinator'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="es-entryBar__sort">
            <span className="es-sr-only">Sort</span>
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

      {mayChange && rows.length > 0 && !error && (
        <div className="es-entSel">
          <label className="es-entSel__all">
            <AllBox
              checked={allTicked}
              mixed={selected.length > 0 && !allTicked}
              onChange={() =>
                setTicked(allTicked ? new Set() : new Set(rows.map((tile) => keyOf(tile))))
              }
            />
            Select all {N.format(rows.length)}
          </label>
          {selected.length > 0 && (
            <>
              <span className="es-entSel__count" role="status">
                {N.format(selected.length)} {selected.length === 1 ? 'entry' : 'entries'} selected
              </span>
              <button
                type="button"
                className="es-entSel__clear"
                onClick={() => setTicked(new Set())}
              >
                Clear
              </button>
              <button
                type="button"
                className="es-entSel__remove"
                onClick={() => setConfirming(selected)}
              >
                <TrashIcon />
                Remove {N.format(selected.length)} {selected.length === 1 ? 'entry' : 'entries'}
              </button>
            </>
          )}
        </div>
      )}

      {error ? (
        <p className="es-notice es-entryGrid__notice" role="alert">
          {errorMessage(error, 'The entries could not be loaded.')}
        </p>
      ) : pending ? (
        <p className="es-tiles__empty es-muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="es-tiles__empty es-muted">
          {filters.q || filters.kind
            ? 'Nothing matches. Try another search or segment.'
            : "Nothing yet. Upload students' files above and their sheets appear here as they are read."}
        </p>
      ) : (
        <ul className="es-ecards">
          {rows.map((tile) => (
            <EntryCard
              key={keyOf(tile)}
              tile={tile}
              pages={pagesOf.get(tile.batch_id)}
              selectable={mayChange}
              selected={ticked.has(keyOf(tile))}
              onToggle={() => toggle(tile)}
              onRemove={() => setConfirming([tile])}
              onOpen={() => onOpen(openedOf(tile))}
            />
          ))}
        </ul>
      )}

      {total > 0 && (
        <Pager
          className="es-entryGrid__pager"
          page={filters.page}
          pageSize={ENTRY_PAGE_SIZE}
          total={total}
          itemLabel="entries"
          onPageChange={(page) => setFilter({ page })}
        />
      )}

      <ConfirmModal
        open={confirming !== null}
        onCancel={() => setConfirming(null)}
        onConfirm={() => void removeConfirmed()}
        destructive
        loading={remove.isPending}
        title={
          many
            ? `Remove ${N.format(confirming?.length ?? 0)} entries?`
            : `Remove ${confirming?.[0] ? titleOf(confirming[0]) : 'this entry'}?`
        }
        confirmLabel="Remove"
        message={
          'A submission is removed with its sheets, and its student shows as having nothing ' +
          'uploaded unless they have another. A page with no student is thrown away.'
        }
      />
    </>
  )
}

/** A header checkbox that can say "some of them". */
function AllBox({
  checked,
  mixed,
  onChange,
}: {
  checked: boolean
  mixed: boolean
  onChange: () => void
}) {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current) box.current.indeterminate = mixed
  }, [mixed])
  return <input ref={box} type="checkbox" checked={checked} onChange={onChange} />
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
      className="es-ktabs__tab"
      onClick={onClick}
    >
      {children}
      {count !== undefined && (
        <span className="es-ktabs__count" data-warn={warn || undefined}>
          {N.format(count)}
        </span>
      )}
    </button>
  )
}

function EntryCard({
  tile,
  pages,
  selectable,
  selected,
  onToggle,
  onRemove,
  onOpen,
}: {
  tile: TileOut
  pages: number | undefined
  selectable: boolean
  selected: boolean
  onToggle: () => void
  onRemove: () => void
  onOpen: () => void
}) {
  const tag = TAG[tile.kind as Kind]
  const loose = tile.name === null
  // An unmatched student's file: tagged, and its pages counted below.
  const unmatchedFile = loose && tile.match_by === 'filename'
  const title = titleOf(tile)
  return (
    <li className="es-ecard" data-selected={selected || undefined} data-kind={tile.kind}>
      <button type="button" className="es-ecard__open" onClick={onOpen}>
        <span className="es-ecard__picture">
          <img src={tile.thumb_url} alt="" loading="lazy" decoding="async" />
          <span className="es-ecard__tags">
            {tag && (!loose || unmatchedFile) && <Pill tone={tag.tone}>{tag.label}</Pill>}
            {tile.sheet_count > 1 && !unmatchedFile && <Pill>{tile.sheet_count} sheets</Pill>}
          </span>
        </span>
        <span className="es-ecard__text">
          <span className="es-ecard__status">
            <span className="es-ecard__dot" aria-hidden="true" />
            <span className="es-ecard__title">{title}</span>
          </span>
          {loose ? (
            <>
              <span className="es-ecard__meta" title={tile.filename}>
                {tile.filename}
              </span>
              <span className="es-ecard__meta">
                {tile.match_by === 'filename'
                  ? `${N.format(tile.sheet_count)} ${tile.sheet_count === 1 ? 'page' : 'pages'}`
                  : `Page ${tile.page_number}${pages ? ` of ${N.format(pages)}` : ''}`}
              </span>
            </>
          ) : (
            <>
              <span className="es-ecard__meta">
                {`${tile.reg_no ?? ''} · ${tile.class_label ?? ''}`}
              </span>
              <span className="es-ecard__meta" title={tile.school ?? undefined}>
                {tile.school}
              </span>
            </>
          )}
        </span>
      </button>
      {selectable && (
        <>
          <input
            type="checkbox"
            className="es-ecard__check"
            checked={selected}
            onChange={onToggle}
            aria-label={`Select ${title}`}
          />
          <button
            type="button"
            className="es-ecard__trash"
            onClick={onRemove}
            aria-label={`Remove ${title}`}
          >
            <TrashIcon />
          </button>
        </>
      )}
    </li>
  )
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4h11M6 4V2.75h4V4M4 4l.6 9.25h6.8L12 4M6.75 6.5v4.5M9.25 6.5v4.5" />
    </svg>
  )
}
