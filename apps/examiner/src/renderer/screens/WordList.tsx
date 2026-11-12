import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, Card, Pager, Pill, Select, Table, toast, type Column } from '@extraschool/ui'

import type { Level, PoolCounts, Scope } from '../../shared/exam'
import type { SyncOutcome, SyncProgress, SyncState } from '../../shared/sync'
import type { WordPage, WordRow } from '../../shared/words'
import { useNewWords } from '../hooks/useNewWords'

/**
 * The word list (EX-006), DESIGN.md 4.3.
 *
 * Sync card, four counts, the table with search and filters, fifteen a page.
 * This is the screen an examiner is on before a session and the one they
 * check when a word they were told about is not there.
 *
 * The table is a page at a time from SQL rather than a filter over an array
 * held here. A national list is a few thousand words; keeping all of them in
 * the renderer to show fifteen is a screen that gets slower every season for
 * a benefit nobody can see.
 */

const SCOPES: { value: Scope | 'all'; label: string }[] = [
  { value: 'all', label: 'Every scope' },
  { value: 'national', label: 'National' },
  { value: 'state', label: 'State' },
]

const LEVELS: { value: Level | 'all'; label: string }[] = [
  { value: 'all', label: 'Both levels' },
  { value: 1, label: 'Level 1' },
  { value: 2, label: 'Level 2' },
]

/** Long enough that a word is not searched letter by letter, short enough
 *  that the table does not feel stuck. DESIGN.md 6 asks for 300 ms. */
const DEBOUNCE_MS = 300

interface Props {
  counts: PoolCounts | null
  onSetUpSession: () => void
  /**
   * A sync finished and the local word list changed.
   *
   * The pool counts live in App (see the comment beside them there), so a
   * sync that downloads the first ten words has to say so — otherwise the
   * table fills and `Set up a session` stays disabled, because the counts
   * that gate it were read before any words existed. That is what an
   * examiner meets on their very first use, and nothing on screen explains
   * it; found by the EX-015 end-to-end run.
   */
  onSynced?: () => void
  /** True while a session runs. The poll stops rather than being told
   *  no every sixty seconds for the length of a contest. */
  sessionRunning?: boolean
}

function describe(outcome: SyncOutcome | null): string | null {
  if (outcome === null) return null
  if (outcome.ok) {
    const { added, updated, deleted } = outcome.words
    if (added + updated + deleted === 0) return 'Already up to date.'
    const parts = [
      added > 0 ? `${added} new` : null,
      updated > 0 ? `${updated} changed` : null,
      deleted > 0 ? `${deleted} withdrawn` : null,
    ].filter(Boolean)
    const audio = outcome.audio.downloaded > 0 ? `, ${outcome.audio.downloaded} recordings` : ''
    return `${parts.join(', ')}${audio}.`
  }
  // Each failure says what an examiner can do about it, and offline says
  // nothing alarming: a laptop in a school hall is offline most of the day.
  switch (outcome.reason) {
    case 'offline':
      return 'No connection. The words already on this computer still work.'
    case 'not_configured':
      return 'This copy has no portal address configured.'
    case 'signed_out':
      return 'Sign in again to sync.'
    case 'session_running':
      return 'Not while a session is running.'
    default:
      return outcome.detail ?? 'The portal could not be reached.'
  }
}

function whenSynced(iso: string | null): string {
  if (!iso) return 'never'
  const then = new Date(iso)
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return then.toLocaleString()
}

export function WordList({ counts, onSetUpSession, onSynced, sessionRunning = false }: Props) {
  const [page, setPage] = useState<WordPage | null>(null)
  const [q, setQ] = useState('')
  const [level, setLevel] = useState<Level | 'all'>('all')
  const [scope, setScope] = useState<Scope | 'all'>('all')
  const [pageNumber, setPageNumber] = useState(1)

  const [sync, setSync] = useState<SyncState | null>(null)
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [syncing, setSyncing] = useState(false)
  const newWords = useNewWords({ paused: sessionRunning || syncing })

  // The query that is in flight, so a slow page cannot overwrite a newer
  // one. Without this, typing quickly leaves the table showing results for
  // a term the box no longer contains.
  const latest = useRef(0)

  const load = useCallback(
    (next: { q: string; level: Level | 'all'; scope: Scope | 'all'; page: number }) => {
      const ticket = (latest.current += 1)
      window.examiner.listWords(next).then(
        (result) => {
          if (ticket !== latest.current) return
          setPage(result)
          // Main clamps the page, so a filter change that shortens the list
          // moves the pager rather than showing an empty table.
          setPageNumber(result.page)
        },
        () => {
          if (ticket === latest.current) setPage({ rows: [], total: 0, page: 1, pageSize: 15 })
        },
      )
    },
    [],
  )

  // Debounced on the search term only. Changing a filter is a decision and
  // should feel immediate; typing is not, and a request per keystroke is
  // one the database does not need.
  useEffect(() => {
    const id = setTimeout(
      () => {
        load({ q, level, scope, page: pageNumber })
      },
      q ? DEBOUNCE_MS : 0,
    )
    return () => {
      clearTimeout(id)
    }
  }, [q, level, scope, pageNumber, load])

  useEffect(() => {
    window.examiner.getSyncState().then(setSync, () => {})
    return window.examiner.onSyncProgress(setProgress)
  }, [])

  const runSync = async () => {
    setSyncing(true)
    setProgress({ phase: 'words', done: 0, total: 0 })
    const outcome = await window.examiner.syncNow()
    setSyncing(false)
    setProgress(null)

    const [state] = await Promise.all([window.examiner.getSyncState()])
    setSync(state)
    load({ q, level, scope, page: pageNumber })

    const message = describe(outcome)
    if (message) toast(message, { tone: outcome.ok ? 'success' : 'warning' })

    // Asked again rather than assumed to be zero: a word can be added
    // between the sync finishing and this running, and a badge that cleared
    // itself would hide it until the next minute.
    newWords.refresh()

    // The pool counts are App's, and they gate `Set up a session`.
    onSynced?.()
  }

  const columns: Column<WordRow>[] = [
    {
      key: 'word',
      header: 'Word',
      width: '22%',
      render: (row) => <span className="words__word">{row.word}</span>,
    },
    {
      key: 'meaning',
      header: 'Meaning',
      render: (row) =>
        row.meaning ? (
          <span className="words__meaning">{row.meaning}</span>
        ) : (
          // Level 2 shows the meaning to the student after the word plays,
          // so a Level 2 word without one cannot be run -- worth seeing on
          // this screen rather than in a school hall.
          <span className="words__missing">{row.level === 2 ? 'Needed for Level 2' : '—'}</span>
        ),
    },
    {
      key: 'level',
      header: 'Level',
      width: '9%',
      render: (row) => <Pill tone={row.level === 2 ? 'accent' : 'neutral'}>L{row.level}</Pill>,
    },
    {
      key: 'scope',
      header: 'Scope',
      width: '12%',
      render: (row) => <span className="words__scope">{row.scope}</span>,
    },
    {
      key: 'audio',
      header: 'Audio',
      width: '13%',
      render: (row) => {
        if (!row.hasAudio) return <span className="words__missing">Not recorded</span>
        if (!row.cached) return <Pill tone="warning">Not downloaded</Pill>
        return <Pill tone="success">Ready</Pill>
      },
    },
  ]

  const total = counts?.both
  const ready = page !== null

  return (
    <main className="shell__main">
      <Card title="Sync" subtitle={`Last synced ${whenSynced(sync?.lastSyncedAt ?? null)}`}>
        <div className="shell__row">
          <Button loading={syncing} onClick={() => void runSync()}>
            {newWords.pending > 0 && !syncing && (
              // The dot is the thing seen from across a desk; the words are
              // for when it has been noticed. Marked aria-hidden because the
              // label already says the number.
              <span className="words__dot" aria-hidden="true" />
            )}
            {newWords.pending > 0 && !syncing
              ? `${newWords.pending} new ${newWords.pending === 1 ? 'word' : 'words'} — sync`
              : 'Sync words'}
          </Button>
          {progress && (
            <span className="words__progress">
              {progress.phase === 'words' && 'Fetching words…'}
              {progress.phase === 'audio' &&
                `Downloading recordings ${progress.done} of ${progress.total}…`}
              {progress.phase === 'done' && 'Done.'}
              {progress.phase === 'failed' && 'Could not finish.'}
            </span>
          )}
          {!progress && sync?.last && (
            <span className="words__progress">{describe(sync.last)}</span>
          )}
        </div>
      </Card>

      <div className="words__counts">
        <div>
          <b>{total ? total[1] + total[2] : '—'}</b>
          <span>Words on this computer</span>
        </div>
        <div>
          <b>{total ? total[1] : '—'}</b>
          <span>Level 1</span>
        </div>
        <div>
          <b>{total ? total[2] : '—'}</b>
          <span>Level 2</span>
        </div>
        <div>
          <b>{counts ? counts.national[1] + counts.national[2] : '—'}</b>
          <span>National pool</span>
        </div>
      </div>

      <Card title="Words" subtitle={ready ? `${page.total} matching` : 'Reading…'}>
        <div className="words__filters">
          <input
            className="words__search"
            type="search"
            value={q}
            placeholder="Search a word or its meaning"
            aria-label="Search words"
            onChange={(event) => {
              setQ(event.target.value)
              // Any change to the filters starts again at page one: staying
              // on page four of a list that now has two is how a search
              // comes back empty for a term that has plenty.
              setPageNumber(1)
            }}
          />
          <Select
            label="Level"
            value={String(level)}
            onChange={(event) => {
              const next = event.target.value
              setLevel(next === 'all' ? 'all' : next === '2' ? 2 : 1)
              setPageNumber(1)
            }}
          >
            {LEVELS.map((option) => (
              <option key={String(option.value)} value={String(option.value)}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select
            label="Scope"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value as Scope | 'all')
              setPageNumber(1)
            }}
          >
            {SCOPES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>

        <Table
          caption="Words on this computer"
          columns={columns}
          rows={page?.rows ?? []}
          rowKey={(row) => row.id}
          empty={
            q || level !== 'all' || scope !== 'all'
              ? 'No words match those filters.'
              : 'No words yet. Press Sync words to fetch them from the portal.'
          }
        />

        {ready && page.total > page.pageSize && (
          <Pager
            page={page.page}
            pageSize={page.pageSize}
            total={page.total}
            itemLabel="words"
            onPageChange={setPageNumber}
          />
        )}
      </Card>

      <div className="words__next">
        <Button
          variant="primary"
          onClick={onSetUpSession}
          disabled={!total || total[1] + total[2] === 0}
        >
          Set up a session →
        </Button>
      </div>
    </main>
  )
}
