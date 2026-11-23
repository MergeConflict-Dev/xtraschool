import { useCallback, useEffect, useRef, useState } from 'react'

import { Button, Card, Pager, Pill, Select, Table, type Column } from '@extraschool/ui'

import type { Level, PoolCounts, Scope } from '../../shared/exam'
import { SyncProgressPanel } from '../components/SyncProgress'
import type { UseSync } from '../hooks/useSync'
import type { WordPage, WordRow } from '../../shared/words'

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
   * Kept on the props even though `useSync` already tells App: the counts
   * gate `Set up a session`, and the EX-015 run found a first-use bug where
   * the table filled while the button stayed disabled because the counts
   * were read before any words existed.
   */
  onSynced?: () => void
  /** The app's single sync, shared with the top bar's button. */
  sync: UseSync
  newWords: { pending: number; refresh: () => void }
  /** Bumped when a sync started elsewhere changed the rows on screen. */
  reloadToken?: number
  /**
   * The diagnostics screen, if there is one to show.
   *
   * Here rather than in the account menu, which is where it used to be: an
   * examiner never needs it, and it was taking up a line beside Sign out.
   * It still has to be reachable, because it is what somebody on the phone
   * to support is asked to read out, so it sits quietly at the end of the
   * screen they are already looking at.
   */
  onDiagnostics?: () => void
}

function whenSynced(iso: string | null): string {
  if (!iso) return 'never'
  const then = new Date(iso)
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return then.toLocaleString()
}

export function WordList({
  counts,
  onSetUpSession,
  sync,
  newWords,
  reloadToken = 0,
  onDiagnostics,
}: Props) {
  const [page, setPage] = useState<WordPage | null>(null)
  const [q, setQ] = useState('')
  const [level, setLevel] = useState<Level | 'all'>('all')
  const [scope, setScope] = useState<Scope | 'all'>('all')
  const [pageNumber, setPageNumber] = useState(1)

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

  // A sync started from the top bar changes rows this table is showing.
  useEffect(() => {
    if (reloadToken > 0) load({ q, level, scope, page: pageNumber })
    // Only the token: this must fire when a sync lands, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken])

  const columns: Column<WordRow>[] = [
    {
      key: 'word',
      header: 'Word',
      width: '22%',
      render: (row) => (
        <span className="words__word">
          {row.word}
          {/* Beneath the word rather than in a column: only the national
              first round carries one, and a column would be empty on all
              but a few hundred rows. */}
          {row.phonetic && (
            <span className="words__phonetic" lang="en-fonipa">
              {row.phonetic}
            </span>
          )}
        </span>
      ),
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
      render: (row) => <Pill tone={row.level === 2 ? 'accent' : 'gold'}>Level {row.level}</Pill>,
    },
    {
      key: 'class',
      header: 'Class',
      width: '9%',
      // A word with no class is never drawn into a session, so this says so
      // rather than showing a dash that reads as "not applicable".
      render: (row) =>
        row.classNumber == null ? (
          <Pill tone="warning" title="Not asked until the portal gives it a class">
            None
          </Pill>
        ) : (
          <Pill tone="neutral">{row.classNumber}</Pill>
        ),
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

  const total = counts?.all
  const ready = page !== null

  return (
    <main className="shell__main">
      <header className="words__head">
        <div>
          <h1>Word list</h1>
          <p>Words available for Spell Bee sessions on this computer.</p>
        </div>
        <div className="words__sync">
          {/* The state first, then the control: an examiner checks whether
              they need to sync before deciding to. */}
          {sync.progress ? (
            // The pill says only which step is running. The counts, the bars
            // and the estimate are in the panel below the header, where
            // there is room for them to be read rather than glanced at.
            <span className="words__state">
              {sync.progress.phase === 'words' && 'Fetching words…'}
              {sync.progress.phase === 'audio' && 'Downloading recordings…'}
              {sync.progress.phase === 'done' && 'Done.'}
              {sync.progress.phase === 'failed' && 'Could not finish.'}
            </span>
          ) : (
            <span className="words__state words__state--ok">
              <span aria-hidden="true">✓</span> Synced{' '}
              {whenSynced(sync.state?.lastSyncedAt ?? null)}
            </span>
          )}
          <Button loading={sync.syncing} onClick={() => void sync.run()}>
            {newWords.pending > 0 && !sync.syncing && (
              // The dot is the thing seen from across a desk; the words are
              // for when it has been noticed. Marked aria-hidden because the
              // label already says the number.
              <span className="words__dot" aria-hidden="true" />
            )}
            {newWords.pending > 0 && !sync.syncing
              ? `${newWords.pending} new ${newWords.pending === 1 ? 'word' : 'words'} — sync`
              : 'Sync words'}
          </Button>
        </div>
      </header>

      {/* Between the header and the counts: the counts are what the list
          looks like now, and while a sync is running they are a number in
          motion. The panel explains why. */}
      {sync.progress ? <SyncProgressPanel progress={sync.progress} /> : null}

      <div className="words__counts">
        {/* The first tile is the headline number and is coloured for it.
            The two level tiles carry a bar because the split between them is
            what decides whether a session can run at a given level, and a
            bar answers "are these balanced?" faster than two numbers do. */}
        <div className="words__stat words__stat--lead">
          <b>{total ? total[1] + total[2] : '—'}</b>
          <span>Words on this computer</span>
        </div>
        <div className="words__stat">
          <b>{total ? total[1] : '—'}</b>
          <span>Level 1</span>
          <Bar value={total?.[1] ?? 0} of={total ? total[1] + total[2] : 0} />
        </div>
        <div className="words__stat">
          <b>{total ? total[2] : '—'}</b>
          <span>Level 2</span>
          <Bar value={total?.[2] ?? 0} of={total ? total[1] + total[2] : 0} />
        </div>
        <div className="words__stat">
          <b>{counts ? counts.national[1] + counts.national[2] : '—'}</b>
          <span>National pool</span>
        </div>
      </div>

      <Card
        title={
          <span className="words__title">
            Words
            <span className="words__matching">{ready ? `${page.total} matching` : 'Reading…'}</span>
          </span>
        }
        // Top right of the word list, as the prototype has it: the next
        // thing an examiner does after checking the list is start a
        // session, so it belongs beside the heading rather than below a
        // table they have to scroll past.
        actions={
          <Button
            variant="primary"
            size="lg"
            className="words__cta"
            onClick={onSetUpSession}
            disabled={!total || total[1] + total[2] === 0}
          >
            Set up a session →
          </Button>
        }
      >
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

      {onDiagnostics && (
        <p className="words__diagnostics">
          <button type="button" onClick={onDiagnostics}>
            Diagnostics
          </button>
        </p>
      )}
    </main>
  )
}

/**
 * How much of the list sits at one level.
 *
 * Presentational only, and hidden from the accessibility tree: the number
 * beside it already says everything this shows, and a second announcement
 * of the same fact is noise to a screen reader.
 */
function Bar({ value, of }: { value: number; of: number }) {
  const pct = of > 0 ? Math.round((value / of) * 100) : 0
  return (
    <span className="words__bar" aria-hidden="true">
      <span className="words__bar-fill" style={{ width: `${pct}%` }} />
    </span>
  )
}
