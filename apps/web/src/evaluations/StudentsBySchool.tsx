import type { FolderNode } from '@extraschool/api-client'
import { useId, useMemo, useState } from 'react'

const N = new Intl.NumberFormat('en-IN')

/**
 * The contest's students, by state and school (PT-006).
 *
 * The first version rendered the folder tree as it is stored -- every
 * state, school, class and section on its own full-width row, all expanded.
 * A real master of 1,295 students made that hundreds of rows, with each
 * count 1,700 px from the name it belonged to. This is the same tree read
 * the way people look for things in it:
 *
 * - **States are headings**, because there are two or three of them.
 * - **Schools are rows, collapsed.** A school is the unit a coordinator
 *   hands over, so it is what people look for; a class is found inside it.
 * - **A school opens onto its classes as a grid**, each with its sections
 *   on one line ("A 4 · B 3") rather than a row apiece.
 *
 * Generic over depth: whatever is at the second level is a row and the
 * third a cell, so a hand-made State → Class tree from before the importer
 * still reads.
 */
export function StudentsBySchool({ tree }: { tree: readonly FolderNode[] }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [closedStates, setClosedStates] = useState<ReadonlySet<string>>(new Set())
  const searchId = useId()

  const schoolCount = tree.reduce((sum, state) => sum + (state.children?.length ?? 0), 0)
  const needle = query.trim().toLowerCase()

  const states = useMemo(
    () =>
      tree
        .map((state) => ({
          state,
          schools: (state.children ?? []).filter(
            (school) => !needle || school.name.toLowerCase().includes(needle),
          ),
        }))
        .filter(({ schools }) => !needle || schools.length > 0),
    [tree, needle],
  )

  function toggle(set: ReadonlySet<string>, id: string): Set<string> {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  }

  return (
    <div className="es-schools">
      {schoolCount > 6 && (
        <div className="es-schools__search">
          <label htmlFor={searchId} className="es-sr-only">
            Find a school
          </label>
          <input
            id={searchId}
            type="search"
            className="es-schools__input"
            placeholder={`Find a school among ${N.format(schoolCount)}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}

      {states.length === 0 && <p className="es-muted">No school matches “{query.trim()}”.</p>}

      {states.map(({ state, schools }) => {
        const collapsed = closedStates.has(state.id) && !needle
        return (
          <section key={state.id} className="es-schools__state">
            <button
              type="button"
              className="es-schools__stateHead"
              aria-expanded={!collapsed}
              onClick={() => setClosedStates((set) => toggle(set, state.id))}
            >
              <Chevron open={!collapsed} />
              <span className="es-schools__stateName">{state.name}</span>
              <span className="es-schools__meta">
                {plural(state.children?.length ?? 0, 'school')} ·{' '}
                {plural(state.students ?? 0, 'student')}
              </span>
            </button>

            {!collapsed && (
              <ul className="es-schools__list">
                <li className="es-schools__columns" aria-hidden="true">
                  <span />
                  <span>School</span>
                  <span>Classes</span>
                  <span>Students</span>
                </li>
                {schools.map((school) => {
                  const expanded = open.has(school.id)
                  const classes = school.children ?? []
                  return (
                    <li key={school.id} className="es-schools__item">
                      <button
                        type="button"
                        className="es-schools__row"
                        aria-expanded={expanded}
                        onClick={() => setOpen((set) => toggle(set, school.id))}
                      >
                        <Chevron open={expanded} />
                        <span className="es-schools__name">{school.name}</span>
                        <span className="es-schools__range">{classRange(classes)}</span>
                        <span className="es-schools__count">{N.format(school.students ?? 0)}</span>
                      </button>

                      {expanded && (
                        <ul className="es-classes" aria-label={`Classes at ${school.name}`}>
                          {classes.map((klass) => (
                            <li key={klass.id} className="es-classes__cell">
                              <span className="es-classes__name">{klass.name}</span>
                              <span className="es-classes__count">
                                {N.format(klass.students ?? 0)}
                              </span>
                              {(klass.children?.length ?? 0) > 0 && (
                                <span className="es-classes__sections">
                                  {klass.children?.map((section, index) => (
                                    <span key={section.id}>
                                      {index > 0 && ' · '}
                                      {section.name}{' '}
                                      <span className="es-classes__n">{section.students ?? 0}</span>
                                    </span>
                                  ))}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        )
      })}
    </div>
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
