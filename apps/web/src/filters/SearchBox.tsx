import { useEffect, useState } from 'react'

/** DEVELOPMENT.md 5: debounced search, 300 ms. */
export const SEARCH_DEBOUNCE_MS = 300

/**
 * A search box whose value lives in the URL.
 *
 * The debounce is inside rather than at the call site because it is not a
 * choice any caller should be making: every one of these commits into the
 * query string, and a filter that rewrites the URL on each keystroke fills
 * the back button with half-typed words.
 *
 * Three filter bars had their own copy of this markup and their own call to
 * the hook below. The third was the users screen (PT-002), which is the
 * point at which a fourth becomes likely.
 */
export function SearchBox({
  value,
  onSearch,
  placeholder,
  label = 'Search',
}: {
  value: string
  onSearch: (value: string) => void
  placeholder: string
  label?: string
}) {
  const [text, setText] = useDebounced(value, onSearch)

  return (
    <div className="es-search">
      <span className="es-search__icon" aria-hidden="true">
        {/* Inline rather than an icon font: two paths, and the CSP allows no
            stylesheet host that would carry one. */}
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor">
          <circle cx="7" cy="7" r="4.5" strokeWidth="1.6" />
          <path d="M10.5 10.5 14 14" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </div>
  )
}

/**
 * The search box types faster than the API can answer.
 *
 * The committed value trails the typed one by 300 ms. Returning both is the
 * point: the input stays responsive because it renders `text`, while the
 * query only moves when typing stops.
 *
 * Exported because it is the part worth testing on its own, and because a
 * filter that is not a text box -- a number, a date typed by hand -- may
 * want the same behaviour without the search markup.
 */
export function useDebounced(
  initial: string,
  commit: (value: string) => void,
): [string, (value: string) => void] {
  const [text, setText] = useState(initial)
  const [known, setKnown] = useState(initial)

  // The URL is the source of truth, so a Back press or a cleared filter has
  // to pull the box with it -- otherwise the input keeps the old text while
  // the list shows something else.
  //
  // Adjusted during render rather than in an effect. React documents this
  // shape for exactly this case ("adjusting state when a prop changes"): it
  // re-renders before touching the DOM, where an effect paints the stale
  // value first and corrects it afterwards.
  if (initial !== known) {
    setKnown(initial)
    setText(initial)
  }

  useEffect(() => {
    if (text === initial) return
    const timer = window.setTimeout(() => commit(text), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [text, initial, commit])

  return [text, setText]
}
