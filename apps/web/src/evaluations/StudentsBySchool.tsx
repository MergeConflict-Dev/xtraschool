import type { FolderNode } from '@extraschool/api-client'
import { useId, useMemo, useState } from 'react'

const N = new Intl.NumberFormat('en-IN')

/**
 * The contest's students, by state and school (PT-006).
 *
 * Three columns, read left to right: the states, each with its share of
 * the students; the schools in the chosen state, largest first; and the
 * chosen school's classes. A real master is over a thousand students in
 * thirty-odd schools, so the middle column shows the first few and says
 * how many more there are; a search looks through every one.
 *
 * Generic over depth: whatever is at the second level is a "school" and
 * the third a "class", so a hand-made State → Class tree from before the
 * importer still reads.
 */
const SCHOOLS_SHOWN = 5

type Sort = 'most' | 'fewest' | 'name'

const SORTS: Record<Sort, string> = {
  most: 'Most students first',
  fewest: 'Fewest students first',
  name: 'Name A to Z',
}

interface Row {
  school: FolderNode
  state: FolderNode
}

export function StudentsBySchool({ tree }: { tree: readonly FolderNode[] }) {
  const [query, setQuery] = useState('')
  const [onlyState, setOnlyState] = useState('')
  const [sort, setSort] = useState<Sort>('most')
  const [everyOne, setEveryOne] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const searchId = useId()
  const sortId = useId()

  const total = tree.reduce((sum, state) => sum + (state.students ?? 0), 0)
  const allRows = useMemo(
    () => tree.flatMap((state) => (state.children ?? []).map((school): Row => ({ school, state }))),
    [tree],
  )
  const needle = query.trim().toLowerCase()

  const rows = useMemo(() => {
    const kept = allRows.filter(
      ({ school, state }) =>
        (!onlyState || state.id === onlyState) &&
        (!needle || school.name.toLowerCase().includes(needle)),
    )
    const by = (row: Row) => row.school.students ?? 0
    return kept.sort((a, b) =>
      sort === 'name'
        ? a.school.name.localeCompare(b.school.name)
        : sort === 'most'
          ? by(b) - by(a) || a.school.name.localeCompare(b.school.name)
          : by(a) - by(b) || a.school.name.localeCompare(b.school.name),
    )
  }, [allRows, onlyState, needle, sort])

  const shown = everyOne || needle ? rows : rows.slice(0, SCHOOLS_SHOWN)
  const hidden = rows.length - shown.length
  const biggest = Math.max(1, ...rows.map((row) => row.school.students ?? 0))
  const selected = rows.find((row) => row.school.id === chosen) ?? rows[0]

  function pickState(id: string) {
    setOnlyState(id)
    setEveryOne(false)
  }

  return (
    <div className="es-sbs">
      <nav className="es-sbs__states" aria-label="States">
        <div className="es-sbs__head" aria-hidden="true">
          <span>State</span>
          <span>Students</span>
        </div>
        <ul>
          <StateRow
            name="All states"
            students={total}
            share={100}
            current={onlyState === ''}
            onPick={() => pickState('')}
          />
          {tree.map((state) => (
            <StateRow
              key={state.id}
              name={titleCase(state.name)}
              students={state.students ?? 0}
              share={total > 0 ? ((state.students ?? 0) / total) * 100 : 0}
              current={onlyState === state.id}
              onPick={() => pickState(state.id)}
            />
          ))}
        </ul>
      </nav>

      <div className="es-sbs__schools">
        <div className="es-sbs__tools">
          <div className="es-sbs__search">
            <label htmlFor={searchId} className="es-sr-only">
              Find a school
            </label>
            <SearchIcon />
            <input
              id={searchId}
              type="search"
              className="es-sbs__input"
              placeholder={`Find a school among ${N.format(allRows.length)}`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <label htmlFor={sortId} className="es-sr-only">
            Order
          </label>
          <select
            id={sortId}
            className="es-sbs__select"
            value={sort}
            onChange={(event) => setSort(event.target.value as Sort)}
          >
            {(Object.keys(SORTS) as Sort[]).map((key) => (
              <option key={key} value={key}>
                {SORTS[key]}
              </option>
            ))}
          </select>
        </div>

        <div className="es-sbs__head es-sbs__head--schools" aria-hidden="true">
          <span>School</span>
          <span>Classes</span>
          <span>Students</span>
        </div>

        {rows.length === 0 ? (
          <p className="es-muted es-sbs__none">
            {needle ? `No school matches “${query.trim()}”.` : 'No schools in this state.'}
          </p>
        ) : (
          <ul className="es-sbs__list" aria-label="Schools">
            {shown.map(({ school, state }) => {
              const n = school.students ?? 0
              const current = selected?.school.id === school.id
              return (
                <li key={school.id}>
                  <button
                    type="button"
                    className="es-sbs__row"
                    aria-pressed={current}
                    onClick={() => setChosen(school.id)}
                  >
                    <span className="es-sbs__name">
                      <span className="es-sbs__school">{school.name}</span>
                      <span className="es-sbs__where">{titleCase(state.name)}</span>
                    </span>
                    <span className="es-sbs__classes">{classRange(school.children ?? [])}</span>
                    <span className="es-sbs__count">
                      <strong>{N.format(n)}</strong>
                      <span className="es-sbs__bar" aria-hidden="true">
                        <span style={{ width: `${((n / biggest) * 100).toFixed(1)}%` }} />
                      </span>
                    </span>
                    <Chevron />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {hidden > 0 && (
          <button type="button" className="es-sbs__more" onClick={() => setEveryOne(true)}>
            Show {plural(hidden, 'more school')}
          </button>
        )}
      </div>

      {selected && <SchoolDetail row={selected} />}
    </div>
  )
}

function StateRow({
  name,
  students,
  share,
  current,
  onPick,
}: {
  name: string
  students: number
  share: number
  current: boolean
  onPick: () => void
}) {
  return (
    <li>
      <button type="button" className="es-sbs__state" aria-pressed={current} onClick={onPick}>
        <span className="es-sbs__stateName">{name}</span>
        <strong className="es-sbs__stateN">{N.format(students)}</strong>
        <span className="es-sbs__bar es-sbs__bar--state" aria-hidden="true">
          <span style={{ width: `${share.toFixed(1)}%` }} />
        </span>
        <span className="es-sr-only">{Math.round(share)}% of students</span>
      </button>
    </li>
  )
}

/** The chosen school: how many students, in how many classes, and which. */
function SchoolDetail({ row }: { row: Row }) {
  const { school, state } = row
  const classes = school.children ?? []
  const most = Math.max(1, ...classes.map((klass) => klass.students ?? 0))
  return (
    <aside className="es-sbs__detail" aria-label={`About ${school.name}`}>
      <p className="es-sbs__eyebrow">{titleCase(state.name)}</p>
      <h3 className="es-sbs__detailName">{school.name}</h3>
      <dl className="es-sbs__figures">
        <div>
          <dd>{N.format(school.students ?? 0)}</dd>
          <dt>students</dt>
        </div>
        <div>
          <dd>{N.format(classes.length)}</dd>
          <dt>{classes.length === 1 ? 'class' : 'classes'}</dt>
        </div>
      </dl>
      {classes.length > 0 && (
        <>
          <h4 className="es-sbs__detailHead">Students in each class</h4>
          <ul className="es-sbs__classBars" aria-label={`Classes at ${school.name}`}>
            {classes.map((klass) => {
              const n = klass.students ?? 0
              return (
                <li key={klass.id} title={sections(klass)}>
                  <span className="es-sbs__className">{klass.name}</span>
                  <span className="es-sbs__bar es-sbs__bar--class" aria-hidden="true">
                    <span style={{ width: `${((n / most) * 100).toFixed(1)}%` }} />
                  </span>
                  <strong className="es-sbs__classN">{N.format(n)}</strong>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </aside>
  )
}

/** "TAMIL NADU" reads as "Tamil Nadu" in a heading row. */
function titleCase(name: string): string {
  return name.toLowerCase().replace(/(^|[\s(-])\p{L}/gu, (m) => m.toUpperCase())
}

/** "Sections: A1 7 · A2 4", for the class row's tooltip. */
function sections(klass: FolderNode): string | undefined {
  const parts = klass.children ?? []
  if (parts.length === 0) return undefined
  return `Sections: ${parts.map((s) => `${s.name} ${N.format(s.students ?? 0)}`).join(' · ')}`
}

function SearchIcon() {
  return (
    <svg className="es-sbs__icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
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
 * classes themselves are in the panel beside.
 */
function classRange(classes: readonly FolderNode[]): string {
  if (classes.length === 1) return classes[0]?.name ?? ''
  return plural(classes.length, 'class', 'classes')
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${N.format(n)} ${n === 1 ? one : many}`
}

function Chevron() {
  return (
    <svg className="es-sbs__chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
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
