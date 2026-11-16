import type { ExamSessionOut } from '@extraschool/api-client'
import { Card, Pill, Table, type Column } from '@extraschool/ui'

interface Props {
  sessions: readonly ExamSessionOut[]
  onOpen: (session: ExamSessionOut) => void
  empty: React.ReactNode
  /** "Showing 7 of 7 sessions", under the rows. Omitted while loading. */
  footer?: React.ReactNode
}

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * Minutes, not seconds.
 *
 * A contest runs for tens of minutes, and a column of four-digit second
 * counts is one nobody can compare at a glance. Under a minute is shown as
 * such rather than rounded to "0 min", which would make a session that was
 * opened and closed again look like a missing value.
 */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const SCOPE_LABEL: Record<string, string> = {
  national: 'National',
  state: 'State',
  both: 'Both',
}

/** PT-043: examiner, when, duration, scope, words with the level split, replays. */
export function SessionTable({ sessions, onOpen, empty, footer }: Props) {
  const columns: Column<ExamSessionOut>[] = [
    {
      key: 'examiner',
      header: 'Examiner',
      render: (session) => (
        <div className="es-stack">
          <span>{session.examiner.name}</span>
          <span className="es-stack__sub">{session.examiner.email}</span>
        </div>
      ),
    },
    {
      key: 'started_at',
      header: 'Started',
      render: (session) => WHEN.format(new Date(session.started_at)),
    },
    {
      key: 'duration',
      header: 'Ran for',
      numeric: true,
      width: '96px',
      render: (session) => duration(session.duration_seconds),
    },
    {
      key: 'scope',
      header: 'Scope',
      width: '110px',
      render: (session) => <Pill>{SCOPE_LABEL[session.scope] ?? session.scope}</Pill>,
    },
    {
      key: 'words',
      header: 'Words',
      numeric: true,
      width: '140px',
      render: (session) => (
        <div className="es-stack es-stack--end">
          <span>{session.words.toLocaleString('en-IN')}</span>
          {/* The split only where there is something to split. "0 · 0"
              under a zero is three numbers saying one thing. */}
          {session.words > 0 && (
            <span className="es-stack__sub">
              L1 {session.level_1} · L2 {session.level_2}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'plays',
      header: 'Replays',
      numeric: true,
      width: '92px',
      render: (session) => session.plays.toLocaleString('en-IN'),
    },
  ]

  return (
    <Card flush>
      <Table
        caption="Spell Bee sessions"
        columns={columns}
        rows={sessions}
        rowKey={(session) => session.id}
        onRowClick={onOpen}
        empty={empty}
      />
      {sessions.length > 0 && footer && (
        <div className="es-tableFoot">
          <span>{footer}</span>
        </div>
      )}
    </Card>
  )
}
