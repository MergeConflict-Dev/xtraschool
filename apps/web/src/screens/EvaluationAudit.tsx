import type { ActionOut, AuditLineOut } from '@extraschool/api-client'
import { Card, Pager, SearchSelect } from '@extraschool/ui'
import { useParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import {
  AUDIT_PAGE_SIZES,
  type AuditScope,
  auditCsvUrl,
  useAudit,
  useAuditFilters,
  useAuditOptions,
} from '../evaluations/useAudit'
import { SearchBox } from '../filters/SearchBox'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * PT-036. Everything done to this contest, by whom and when.
 *
 * The log is append-only in the database, so this page can only ever read
 * it. Filters live in the URL so a line can be sent to someone; the CSV
 * carries them. Only an admin reads it (AUDIT_READ): it names every person
 * and what they did.
 */
export function EvaluationAudit() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const { filters } = useAuditFilters()
  const mayRead = role === 'admin'

  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Audit"
      title="Audit"
      lede="Everything done to this contest, by whom and when. Lines can be added, never changed."
      actions={
        mayRead && (
          <a className="es-btn" href={auditCsvUrl(evaluationId, filters)} download>
            Download CSV
          </a>
        )
      }
    >
      {() =>
        mayRead ? (
          <AuditLog
            scope={evaluationId}
            families={CONTEST_FAMILIES}
            searchPlaceholder="Student, file or person"
            empty="Nothing has been done to this contest yet. Each change will be listed here."
          />
        ) : (
          <p className="es-notice">
            Only an admin can read the audit log, because it names everyone and what they did.
          </p>
        )
      }
    </ContestPage>
  )
}

/** A family the "what" filter offers: an action prefix and its words. */
export type AuditFamily = readonly [string, string]

/** The families a contest's "what" filter offers, each covering its actions. */
const CONTEST_FAMILIES: readonly AuditFamily[] = [
  ['contest', 'The contest'],
  ['master', 'Student master'],
  ['folder', 'Folders'],
  ['paper', 'Papers'],
  ['labels', 'QR labels'],
  ['file', 'Student files'],
  ['bundle', 'Bundles'],
  ['sheets', 'Student uploads'],
  ['submission', 'Submissions'],
  ['page', 'Pages'],
  ['run', 'Marking runs'],
  ['check_rule', 'Human check rule'],
  ['mark', 'Mark decisions'],
  ['marks', 'Bulk decisions'],
  ['export', 'Downloads'],
]

/**
 * The log itself -- filters, lines, pager -- for a contest (`scope` its id)
 * or for the platform (`scope` null). The pages around it differ; what a
 * line is and how it is filtered do not.
 */
export function AuditLog({
  scope,
  families,
  searchPlaceholder,
  empty,
}: {
  scope: AuditScope
  families: readonly AuditFamily[]
  searchPlaceholder: string
  empty: string
}) {
  const { filters, setFilter, reset } = useAuditFilters()
  const list = useAudit(scope, filters, true)
  const options = useAuditOptions(scope, true).data?.data
  const rows = list.data?.data ?? []
  const total = list.data?.meta?.total ?? 0
  const filtered =
    filters.actor !== null ||
    filters.action !== null ||
    filters.from !== null ||
    filters.to !== null ||
    filters.q !== ''

  return (
    <>
      <Card flush className="es-people es-audit">
        <div className="es-people__head">
          <h2 className="es-people__title">
            Lines
            {!list.isPending && <span className="es-people__count">{N.format(total)}</span>}
          </h2>
          <div className="es-people__tools">
            <div className="es-people__search">
              <SearchBox
                value={filters.q}
                onSearch={(value) => setFilter({ q: value })}
                placeholder={searchPlaceholder}
              />
            </div>
            <Choose
              label="Who"
              search="Search people"
              value={filters.actor ?? ''}
              onChange={(value) => setFilter({ actor: value || null })}
              options={[
                ['', 'Everyone'],
                ...(options?.actors ?? []).map((a): [string, string] => [a.id, a.name]),
              ]}
            />
            <Choose
              label="What"
              search="Search actions"
              value={filters.action ?? ''}
              onChange={(value) => setFilter({ action: value || null })}
              options={[['', 'Every action'], ...whatOptions(families, options?.actions ?? [])]}
            />
            <label className="es-audit__date">
              <span>From</span>
              <input
                type="date"
                value={filters.from ?? ''}
                max={filters.to ?? undefined}
                onChange={(event) => setFilter({ from: event.target.value || null })}
              />
            </label>
            <label className="es-audit__date">
              <span>To</span>
              <input
                type="date"
                value={filters.to ?? ''}
                min={filters.from ?? undefined}
                onChange={(event) => setFilter({ to: event.target.value || null })}
              />
            </label>
          </div>
        </div>

        {list.isError ? (
          <p className="es-notice es-people__notice" role="alert">
            {errorMessage(list.error, 'The audit log could not be loaded.')}
          </p>
        ) : list.isPending ? (
          <p className="es-tiles__empty es-muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="es-tiles__empty es-muted">
            {filtered ? (
              <>
                Nothing matches.{' '}
                <button type="button" className="es-linkBtn" onClick={reset}>
                  Clear the filters
                </button>
              </>
            ) : (
              empty
            )}
          </p>
        ) : (
          <div className="es-table-scroll" aria-busy={list.isFetching}>
            <table className="es-runs es-audit__table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What</th>
                  <th scope="col">About</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((line) => (
                  <Row key={line.id} line={line} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {total > 0 && (
        <Pager
          page={filters.page}
          pageSize={filters.size}
          total={total}
          itemLabel="lines"
          onPageChange={(page) => setFilter({ page })}
          pageSizes={AUDIT_PAGE_SIZES}
          onPageSizeChange={(size) => setFilter({ size })}
        />
      )}
    </>
  )
}

/** Families first ("Mark decisions"), then each action on its own. */
function whatOptions(
  families: readonly AuditFamily[],
  actions: readonly ActionOut[],
): [string, string][] {
  const offered = families
    .filter(([key]) => actions.some((action) => action.key.startsWith(`${key}.`)))
    .map(([key, label]): [string, string] => [key, label])
  return [...offered, ...actions.map((a): [string, string] => [a.key, `· ${a.label}`])]
}

function Row({ line }: { line: AuditLineOut }) {
  const tone = TONE[line.action.split('.')[0] ?? ''] ?? 'neutral'
  return (
    <tr>
      <td className="es-audit__when">{WHEN.format(new Date(line.at))}</td>
      <td>{line.actor_name}</td>
      <td>
        <span className="es-audit__what" data-tone={tone}>
          {line.what}
        </span>
      </td>
      <td className="es-audit__about">{line.target ?? <span className="es-muted">—</span>}</td>
      <td>
        <Details detail={line.detail} />
      </td>
    </tr>
  )
}

const TONE: Record<string, string> = {
  contest: 'accent',
  mark: 'success',
  marks: 'success',
  export: 'neutral',
  submission: 'danger',
  page: 'warning',
  sheets: 'warning',
  user: 'accent',
  roles: 'warning',
  examiner: 'accent',
  device: 'danger',
  word: 'neutral',
  words: 'neutral',
}

const KEY_WORDS: Record<string, string> = {
  quoted_usd: 'quote $',
  ai_total: 'AI total',
  sample_pct: 'sample %',
  top_n: 'top',
  include_flagged: 'flagged included',
  folders_added: 'folders added',
  with_mobiles: 'with mobiles',
  new_version: 'new version',
}

/** The line's details as short "key value" pieces; a change as "a → b". */
function Details({ detail }: { detail: Record<string, unknown> }) {
  const entries = Object.entries(detail)
  if (entries.length === 0) return <span className="es-muted">—</span>
  return (
    <ul className="es-audit__details">
      {entries.flatMap(([key, value]) =>
        key === 'changed' && value && typeof value === 'object' && !Array.isArray(value) ? (
          Object.entries(value as Record<string, unknown>).map(([field, change]) => (
            <li key={`changed-${field}`}>
              <span className="es-audit__key">{field}</span> {changeText(change)}
            </li>
          ))
        ) : (
          <li key={key}>
            <span className="es-audit__key">{KEY_WORDS[key] ?? key.replace(/_/g, ' ')}</span>{' '}
            {valueText(value)}
          </li>
        ),
      )}
    </ul>
  )
}

function changeText(change: unknown): string {
  if (Array.isArray(change) && change.length === 2) {
    return `${valueText(change[0])} → ${valueText(change[1])}`
  }
  return change === true ? 'changed' : valueText(change)
}

function valueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (value === true) return 'yes'
  if (value === false) return 'no'
  if (Array.isArray(value)) return value.map(valueText).join(', ')
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

function Choose({
  label,
  value,
  onChange,
  options,
  search,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly (readonly [string, string])[]
  /** The search box's placeholder, for a list long enough to have one. */
  search?: string
}) {
  return (
    <SearchSelect
      label={label}
      labelHidden
      value={value}
      onChange={onChange}
      options={options.map(([v, text]) => ({ value: v, label: text }))}
      searchPlaceholder={search ?? `Search ${label.toLowerCase()}`}
      fieldClassName="es-choose"
    />
  )
}
