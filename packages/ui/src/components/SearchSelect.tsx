import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

import { cx } from '../internal/cx'
import { FieldShell } from './Field'

export interface SearchSelectOption {
  value: string
  label: string
}

export interface SearchSelectProps {
  label: ReactNode
  /** Keeps the label for screen readers and takes it off the screen. */
  labelHidden?: boolean
  value: string
  options: readonly SearchSelectOption[]
  onChange: (value: string) => void
  /** The search box's placeholder, e.g. "Search schools". */
  searchPlaceholder?: string
  /** Below this many options the list opens without a search box. */
  searchFrom?: number
  disabled?: boolean
  /** On the trigger. */
  className?: string
  /** On the field around label and trigger. */
  fieldClassName?: string
  hint?: ReactNode
}

/** Past this many matches the list stops and asks for more letters. */
const SHOWN = 200

/**
 * A filter dropdown that can be searched: thirty-three schools, three
 * hundred coordinators. A platform <select> makes people scroll through
 * every one; this opens with a search box and narrows as they type.
 *
 * It looks like a Select and is used where a Select would be, for a filter
 * whose choices come from the data. Short, fixed lists (status, sort) stay
 * platform selects; below `searchFrom` options this one opens as a plain
 * list too, so a contest with two states is not asked to search them.
 *
 * The first option ("All schools") stays at the top whatever is typed: it
 * is how a filter is cleared, and it should never have to be searched for.
 *
 * Keyboard: Enter, Space or ArrowDown opens it; typing narrows; the arrows,
 * Home and End move; Enter picks; Escape closes without picking and puts
 * focus back on the trigger. ARIA follows the combobox-with-listbox
 * pattern: the search box owns the list and names the active option by
 * aria-activedescendant, so focus never leaves it while moving.
 */
export function SearchSelect({
  label,
  labelHidden = false,
  value,
  options,
  onChange,
  searchPlaceholder = 'Search',
  searchFrom = 8,
  disabled = false,
  className,
  fieldClassName,
  hint,
}: SearchSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()
  const searchable = options.length >= searchFrom

  const selected = options.find((option) => option.value === value)

  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return options
    return options.filter(
      (option, index) => index === 0 || option.label.toLocaleLowerCase().includes(needle),
    )
  }, [options, query])
  const shown = matches.slice(0, SHOWN)

  function openList() {
    if (disabled) return
    setQuery('')
    const index = options.findIndex((option) => option.value === value)
    setActive(index < 0 ? 0 : index)
    setOpen(true)
  }

  function close(refocus: boolean) {
    setOpen(false)
    if (refocus) trigger.current?.focus()
  }

  function pick(option: SearchSelectOption) {
    if (option.value !== value) onChange(option.value)
    close(true)
  }

  // Focus moves into the popup as it opens: the search box, or the list
  // itself when there is none.
  useLayoutEffect(() => {
    if (!open) return
    if (searchable) search.current?.focus()
    else list.current?.focus()
  }, [open, searchable])

  // The active option stays in view as the arrows move it.
  useLayoutEffect(() => {
    if (!open) return
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${String(active)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  // A press anywhere else closes it, without picking.
  useEffect(() => {
    if (!open) return
    function away(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  function onTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault()
      openList()
    }
  }

  function onListKey(event: KeyboardEvent) {
    const last = shown.length - 1
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        setActive((index) => Math.min(index + 1, last))
        break
      case 'ArrowUp':
        event.preventDefault()
        setActive((index) => Math.max(index - 1, 0))
        break
      case 'Home':
        if (!searchable) {
          event.preventDefault()
          setActive(0)
        }
        break
      case 'End':
        if (!searchable) {
          event.preventDefault()
          setActive(last)
        }
        break
      case 'Enter': {
        event.preventDefault()
        const option = shown[active]
        if (option) pick(option)
        break
      }
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        close(true)
        break
      case 'Tab':
        setOpen(false)
        break
    }
  }

  const activeId = shown[active] ? `${listId}-${String(active)}` : undefined

  return (
    <FieldShell
      label={label}
      labelHidden={labelHidden}
      {...(hint !== undefined ? { hint } : {})}
      {...(fieldClassName !== undefined ? { className: fieldClassName } : {})}
    >
      {({ id, describedBy }) => (
        <div className="es-searchSelect" ref={root}>
          <button
            ref={trigger}
            id={id}
            type="button"
            className={cx('es-select', 'es-searchSelect__trigger', className)}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-describedby={describedBy}
            // A filter in force looks it: anything but the first ("All").
            data-active={(options.length > 0 && value !== options[0]?.value) || undefined}
            disabled={disabled}
            onClick={() => (open ? close(false) : openList())}
            onKeyDown={onTriggerKey}
          >
            <span className="es-searchSelect__value">{selected?.label ?? value}</span>
          </button>

          {open && (
            <div className="es-searchSelect__popup">
              {searchable && (
                <input
                  ref={search}
                  className="es-searchSelect__search"
                  type="search"
                  role="combobox"
                  aria-label={searchPlaceholder}
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  placeholder={searchPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setActive(0)
                  }}
                  onKeyDown={onListKey}
                />
              )}
              <ul
                ref={list}
                id={listId}
                role="listbox"
                className="es-searchSelect__list"
                tabIndex={searchable ? undefined : -1}
                aria-activedescendant={searchable ? undefined : activeId}
                onKeyDown={searchable ? undefined : onListKey}
              >
                {shown.map((option, index) => (
                  <li
                    // Index first: two schools can share a name in two states.
                    key={`${String(index)}|${option.value}`}
                    id={`${listId}-${String(index)}`}
                    data-index={index}
                    role="option"
                    aria-selected={option.value === value}
                    data-active={index === active || undefined}
                    className="es-searchSelect__option"
                    // Pointer down, not click: the press must not blur the
                    // search box first and close the list under the finger.
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => pick(option)}
                    onPointerMove={() => setActive(index)}
                  >
                    {option.label}
                  </li>
                ))}
                {query.trim() !== '' && matches.length <= 1 ? (
                  <li className="es-searchSelect__none" role="presentation">
                    Nothing matches “{query.trim()}”.
                  </li>
                ) : null}
                {matches.length > SHOWN && (
                  <li className="es-searchSelect__none" role="presentation">
                    {String(matches.length - SHOWN)} more. Type to narrow them.
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>
      )}
    </FieldShell>
  )
}
