import { Dismissable, usePresence } from '@extraschool/ui'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { GROUP_TITLES, type Hit, hits, MIN_LENGTH, useSearch } from './useSearch'

const EXIT_MS = 160
/** Shorter than a list box's 300 ms: this is a jump, not a filter. */
const DEBOUNCE_MS = 200

/**
 * Global search (PT-035): ⌘K or Ctrl K anywhere, type, arrow, Enter.
 *
 * A combobox over one flat list of options, grouped by heading. Flat so the
 * arrow keys walk straight through the groups, as they do in every palette
 * people already know; the headings are for reading, not for stopping at.
 *
 * Focus stays in the input the whole time (aria-activedescendant points at
 * the highlighted row), so typing never has to be resumed after an arrow.
 */
export function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { present, state } = usePresence(open, EXIT_MS)
  if (!present) return null
  return <Palette open={open} state={state} onClose={onClose} />
}

function Palette({
  open,
  state,
  onClose,
}: {
  open: boolean
  state: 'open' | 'closed'
  onClose: () => void
}) {
  const navigate = useNavigate()
  const listId = useId()
  const titleId = useId()
  const [text, setText] = useState('')
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(text), DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [text])

  const search = useSearch(term)
  const asked = term.trim().length >= MIN_LENGTH
  const rows = useMemo(() => (asked ? hits(search.data?.data) : []), [asked, search.data])
  const more = search.data?.data
  const current = rows[Math.min(active, rows.length - 1)]

  // A new answer starts at the top, not wherever the last one was left.
  const [shown, setShown] = useState(rows)
  if (shown !== rows) {
    setShown(rows)
    setActive(0)
  }

  useEffect(() => {
    if (!current) return
    const node = listRef.current?.querySelector(`[data-key="${CSS.escape(current.key)}"]`)
    node?.scrollIntoView?.({ block: 'nearest' })
  }, [current])

  const go = (hit: Hit) => {
    onClose()
    void navigate(hit.to)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!rows.length) return
      const by = event.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (Math.min(i, rows.length - 1) + by + rows.length) % rows.length)
    } else if (event.key === 'Enter' && current) {
      event.preventDefault()
      go(current)
    }
  }

  const groups = (['contests', 'students', 'schools', 'words'] as const)
    .map((group) => ({
      group,
      rows: rows.filter((r) => r.group === group),
      more: more?.[group].more ?? false,
    }))
    .filter((g) => g.rows.length)

  return (
    <Dismissable
      open={open}
      onClose={onClose}
      initialFocus="first"
      className="es-overlay es-overlay--palette"
      state={state}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="es-palette"
      >
        <h2 id={titleId} className="es-sr-only">
          Search
        </h2>
        <div className="es-palette__field">
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.8" />
            <path d="m10.6 10.6 3.4 3.4" />
          </svg>
          <input
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(listId, rows.indexOf(current)) : undefined}
            aria-label="Search contests, students, schools and words"
            placeholder="Search contests, students, schools, words…"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="es-kbd">Esc</kbd>
        </div>

        <div className="es-palette__body" ref={listRef}>
          <div id={listId} role="listbox" aria-label="Results">
            {groups.map(({ group, rows: inGroup, more: hasMore }) => (
              <div key={group} role="group" aria-labelledby={`${listId}-${group}`}>
                <div id={`${listId}-${group}`} className="es-palette__heading" role="presentation">
                  {GROUP_TITLES[group]}
                </div>
                {inGroup.map((hit) => (
                  <div
                    key={hit.key}
                    id={optionId(listId, rows.indexOf(hit))}
                    data-key={hit.key}
                    role="option"
                    aria-selected={hit === current}
                    className="es-palette__option"
                    onMouseMove={() => {
                      const at = rows.indexOf(hit)
                      if (at !== active) setActive(at)
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => go(hit)}
                  >
                    <span className="es-palette__text">
                      <span className="es-palette__title">{hit.title}</span>
                      <span className="es-palette__detail">{hit.detail}</span>
                    </span>
                    <span className="es-palette__opens">{hit.opens}</span>
                  </div>
                ))}
                {hasMore && (
                  <p className="es-palette__more">
                    More {GROUP_TITLES[group].toLowerCase()} match — type more to narrow it down.
                  </p>
                )}
              </div>
            ))}
          </div>
          <Status
            asked={asked}
            loading={search.isFetching}
            error={search.isError}
            found={rows.length}
          />
        </div>

        <div className="es-palette__footer" aria-hidden="true">
          <span>
            <kbd className="es-kbd">↑</kbd> <kbd className="es-kbd">↓</kbd> to move
          </span>
          <span>
            <kbd className="es-kbd">Enter</kbd> to open
          </span>
        </div>
      </div>
    </Dismissable>
  )
}

function Status({
  asked,
  loading,
  error,
  found,
}: {
  asked: boolean
  loading: boolean
  error: boolean
  found: number
}) {
  let message: string | null = null
  if (!asked) message = 'Type a name, a registration number, a school or a word.'
  else if (error) message = 'Search is not answering. Try again in a moment.'
  else if (!found && !loading) message = 'Nothing matches that.'
  if (!message) return null
  return (
    <p className="es-palette__status" role="status">
      {message}
    </p>
  )
}

function optionId(listId: string, index: number) {
  return `${listId}-option-${index}`
}
