import type { FolderNode } from '@extraschool/api-client'
import { useId, useMemo, useState } from 'react'

const N = new Intl.NumberFormat('en-IN')

/**
 * The contest's students, by state and school (PT-006).
 *
 * A table, because the question it answers first is "where are they?":
 * one row per state with its schools, its students and its share as a bar,
 * and a total row underneath. A state opens onto its schools as cards; a
 * school opens onto its classes as a strip of tiles. The first state is
 * open on arrival and the rest closed, so the page shows the shape of the
 * contest before any detail.
 *
 * Long states show their first few schools and say how many more there
 * are; a search shows every match. Generic over depth: whatever is at the
 * second level is a card and the third a tile, so a hand-made State →
 * Class tree from before the importer still reads.
 */
const SCHOOLS_SHOWN = 5

export function StudentsBySchool({ tree }: { tree: readonly FolderNode[] }) {
  const [query, setQuery] = useState('')
  const [onlyState, setOnlyState] = useState('')
  const [openSchools, setOpenSchools] = useState<ReadonlySet<string>>(new Set())
  const [openStates, setOpenStates] = useState<ReadonlySet<string>>(
    () => new Set(tree[0] ? [tree[0].id] : []),
  )
  const [allSchools, setAllSchools] = useState<ReadonlySet<string>>(new Set())
  const searchId = useId()
  const stateId = useId()

  const schoolCount = tree.reduce((sum, state) => sum + (state.children?.length ?? 0), 0)
  const total = tree.reduce((sum, state) => sum + (state.students ?? 0), 0)
  const needle = query.trim().toLowerCase()

  const states = useMemo(
    () =>
      tree
        .filter((state) => !onlyState || state.id === onlyState)
        .map((state) => ({
          state,
          schools: (state.children ?? []).filter(
            (school) => !needle || school.name.toLowerCase().includes(needle),
          ),
        }))
        .filter(({ schools }) => !needle || schools.length > 0),
    [tree, needle, onlyState],
  )

  function toggle(set: ReadonlySet<string>, id: string): Set<string> {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }

  return (
    <div className="es-schools">
      <div className="es-schools__tools">
        <div className="es-schools__search">
          <label htmlFor={searchId} className="es-sr-only">
            Find a school
          </label>
          <SearchIcon />
          <input
            id={searchId}
            type="search"
            className="es-schools__input"
            placeholder={`Find a school among ${N.format(schoolCount)}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {tree.length > 1 && (
          <>
            <label htmlFor={stateId} className="es-sr-only">
              State
            </label>
            <select
              id={stateId}
              className="es-schools__select"
              value={onlyState}
              onChange={(event) => setOnlyState(event.target.value)}
            >
              <option value="">All states</option>
              {tree.map((state) => (
                <option key={state.id} value={state.id}>
                  {titleCase(state.name)}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      <div className="es-schools__table">
        <div className="es-schools__head" aria-hidden="true">
          <span />
          <span>State</span>
          <span className="es-schools__num">Schools</span>
          <span className="es-schools__num">Students</span>
          <span className="es-schools__shareHead">Share of students</span>
        </div>

        {states.length === 0 && (
          <p className="es-muted es-schools__none">No school matches “{query.trim()}”.</p>
        )}

        {states.map(({ state, schools }) => {
          const open = needle !== '' || openStates.has(state.id)
          const share = total > 0 ? ((state.students ?? 0) / total) * 100 : 0
          const everyOne = needle !== '' || allSchools.has(state.id)
          const shown = everyOne ? schools : schools.slice(0, SCHOOLS_SHOWN)
          const hidden = schools.length - shown.length
          return (
            <section key={state.id} className="es-schools__state">
              <button
                type="button"
                className="es-schools__stateRow"
                aria-expanded={open}
                onClick={() => setOpenStates((set) => toggle(set, state.id))}
              >
                <Chevron open={open} />
                <span className="es-schools__stateName">{titleCase(state.name)}</span>
                <span className="es-schools__num es-schools__soft">
                  {N.format(state.children?.length ?? 0)}
                </span>
                <span className="es-schools__num es-schools__strong">
                  {N.format(state.students ?? 0)}
                </span>
                <span className="es-schools__share">
                  <span className="es-schools__bar" aria-hidden="true">
                    <span style={{ width: `${share.toFixed(1)}%` }} />
                  </span>
                  <span className="es-schools__pct">{Math.round(share)}%</span>
                </span>
              </button>

              {open && (
                <div className="es-schools__inside">
                  <div className="es-schools__subhead" aria-hidden="true">
                    <span />
                    <span>School</span>
                    <span className="es-schools__num">Classes</span>
                    <span className="es-schools__num">Students</span>
                  </div>
                  <ul className="es-schools__list">
                    {shown.map((school) => {
                      const expanded = openSchools.has(school.id)
                      const classes = school.children ?? []
                      return (
                        <li key={school.id} className="es-schools__item">
                          <button
                            type="button"
                            className="es-schools__row"
                            aria-expanded={expanded}
                            onClick={() => setOpenSchools((set) => toggle(set, school.id))}
                          >
                            <Chevron open={expanded} />
                            <span className="es-schools__name">{school.name}</span>
                            <span className="es-schools__range">{classRange(classes)}</span>
                            <span className="es-schools__count">
                              {N.format(school.students ?? 0)}
                            </span>
                          </button>

                          {expanded && (
                            <ul className="es-classes" aria-label={`Classes at ${school.name}`}>
                              {classes.map((klass) => (
                                <li
                                  key={klass.id}
                                  className="es-classes__cell"
                                  title={sections(klass)}
                                >
                                  <span className="es-classes__name">{klass.name}</span>
                                  <span className="es-classes__count">
                                    {N.format(klass.students ?? 0)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                  {hidden > 0 && (
                    <button
                      type="button"
                      className="es-schools__more"
                      onClick={() => setAllSchools((set) => toggle(set, state.id))}
                    >
                      + {plural(hidden, 'more school')}
                    </button>
                  )}
                </div>
              )}
            </section>
          )
        })}

        {!needle && !onlyState && tree.length > 1 && (
          <div className="es-schools__total">
            <span />
            <span>All states</span>
            <span className="es-schools__num">{N.format(schoolCount)}</span>
            <span className="es-schools__num">{N.format(total)}</span>
            <span className="es-schools__pct es-schools__totalPct">100%</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** "TAMIL NADU" reads as "Tamil Nadu" in a heading row. */
function titleCase(name: string): string {
  return name.toLowerCase().replace(/(^|[\s(-])\p{L}/gu, (m) => m.toUpperCase())
}

/** "Sections: A1 7 · A2 4", for the tile's tooltip. */
function sections(klass: FolderNode): string | undefined {
  const parts = klass.children ?? []
  if (parts.length === 0) return undefined
  return `Sections: ${parts.map((s) => `${s.name} ${N.format(s.students ?? 0)}`).join(' · ')}`
}

function SearchIcon() {
  return (
    <svg className="es-schools__icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** The four numbers above the list. */
export function studentTotals(tree: readonly FolderNode[]) {
  let schools = 0
  let classes = 0
  const walk = (nodes: readonly FolderNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'school') schools += 1
      if (node.kind === 'class') classes += 1
      walk(node.children ?? [])
    }
  }
  walk(tree)
  return {
    students: tree.reduce((sum, state) => sum + (state.students ?? 0), 0),
    states: tree.length,
    schools,
    classes,
  }
}

/**
 * "4 classes", not "Class V – X".
 *
 * A range was the first version, and it said V, VI, VII, VIII, IX and X to
 * anybody reading it when the school had entered V, VII, IX and X. The
 * classes themselves are one click away.
 */
function classRange(classes: readonly FolderNode[]): string {
  if (classes.length === 1) return classes[0]?.name ?? ''
  return plural(classes.length, 'class', 'classes')
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${N.format(n)} ${n === 1 ? one : many}`
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className="es-chevron"
      data-open={open || undefined}
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
    >
      <path
        d="M6 4l4 4-4 4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
