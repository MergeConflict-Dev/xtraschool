import type { WordOut } from '@extraschool/api-client'
import { BeeIllustration, Button, ConfirmModal, Pager, toast } from '@extraschool/ui'
import { useState } from 'react'
import { Link } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { AddWord } from '../spellbee/AddWord'
import { AudioProgress } from '../spellbee/AudioProgress'
import { ConfigureScopes } from '../spellbee/ConfigureScopes'
import { EditWord } from '../spellbee/EditWord'
import { ImportWords } from '../spellbee/ImportWords'
import { PAGE_SIZE, useWordFilters } from '../spellbee/filters'
import { useSpeaker } from '../spellbee/useSpeak'
import { useRemoveWord, useWordStats, useWords } from '../spellbee/useWords'
import { WordFilterBar } from '../spellbee/WordFilters'
import { WordTable } from '../spellbee/WordTable'

/**
 * One figure on the hero.
 *
 * An em dash until the first load answers, rather than a zero: zero is a
 * fact about the word list ("no words match these filters") and showing it
 * before anything has been counted states that fact wrongly.
 */
function Stat({
  label,
  value,
  share,
}: {
  label: string
  value: number | undefined
  /** The total this is a part of. Omitted where a share is meaningless:
   *  Words is the whole, and Classes is not a slice of it. */
  share?: number | undefined
}) {
  // Only once both numbers are in, and never over an empty list: "0 (0%)"
  // reads as a measurement when it is really an absence.
  const percent =
    share !== undefined && share > 0 && value !== undefined
      ? Math.round((value / share) * 100)
      : null

  return (
    <div className="es-stat">
      <dt>{label}</dt>
      <dd>
        {value === undefined ? '—' : value.toLocaleString('en-IN')}
        {percent !== null && <span className="es-stat__share">{percent}%</span>}
      </dd>
    </div>
  )
}

/** DESIGN.md 3.11. The word list the examiner app syncs from. */
export function SpellBee() {
  const { role } = useCurrentSession()
  const { filters, setFilter, reset, isFiltered } = useWordFilters()
  const words = useWords(filters)
  const stats = useWordStats(filters)
  // Same counts with the class filter lifted, purely for the Class
  // buttons: counting with it on would leave one button and no way back.
  const allClasses = useWordStats({ ...filters, classNumber: null })
  const speaker = useSpeaker()
  const remove = useRemoveWord()

  const [withMeaning, setWithMeaning] = useState(false)
  const [editing, setEditing] = useState<WordOut | null>(null)
  const [removing, setRemoving] = useState<WordOut | null>(null)
  const [importing, setImporting] = useState(false)
  const [configuring, setConfiguring] = useState(false)

  const rows = words.data?.data ?? []
  const total = words.data?.meta?.total ?? 0
  const counts = stats.data?.data
  const classes = counts?.classes

  async function confirmRemove() {
    if (!removing) return
    try {
      await remove.mutateAsync(removing)
      toast.success(`Removed ${removing.word}.`)
      setRemoving(null)
    } catch (error) {
      toast.error(errorMessage(error, 'Could not remove that word.'))
    }
  }

  return (
    <div className="es-page">
      {/* The module's own colour, carried through from the Modules page so
          the two read as the same thing seen at two distances. */}
      <header className="es-hero">
        <svg className="es-hero__pattern" viewBox="0 0 200 120" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <polygon points="60,4 84,18 84,46 60,60 36,46 36,18" />
            <polygon points="108,4 132,18 132,46 108,60 84,46 84,18" />
            <polygon points="132,46 156,60 156,88 132,102 108,88 108,60" />
            <polygon points="84,46 108,60 108,88 84,102 60,88 60,60" />
          </g>
        </svg>

        <div className="es-hero__top">
          <span className="es-hero__icon">
            <BeeIllustration size={46} />
          </span>
          <div>
            <h1>Spell Bee</h1>
            {/* The count moved into the cards, which carry it per level and
                per class and follow the filters. Leaving it here as well
                would be the same number twice, two inches apart. */}
            <p className="es-hero__lede">Word list for the contest</p>
          </div>
        </div>

        <div className="es-hero__bar">
          {/* The same four numbers the filter bar below narrows, so the cards
            and the table always describe the same set. Rendered even while
            loading, with the last values kept, so the row does not collapse
            and shove the buttons about on every keystroke. */}
          <dl
            className="es-stats"
            role="group"
            aria-label="Word counts"
            aria-busy={stats.isPending || undefined}
          >
            <Stat label="Words" value={counts?.total} />
            <Stat label="Level 1" value={counts?.level_1} share={counts?.total} />
            <Stat label="Level 2" value={counts?.level_2} share={counts?.total} />
            <Stat label={classes === 1 ? 'Class' : 'Classes'} value={classes} />
          </dl>

          <div className="es-hero__actions">
            {/*
            Plain links, not fetch-and-blob. Both endpoints answer with a
            file and the request is same-origin, so the cookie goes with it
            and the browser's own download handles the rest -- including a
            name from Content-Disposition, which a blob URL loses.
          */}
            <a className="es-btn es-hero__btn" href="/api/words/template" download>
              Template
            </a>
            <a className="es-btn es-hero__btn" href={exportHref(filters)} download>
              Export Excel
            </a>
            {/* The other half of the module: this screen is what the
                examiners draw from, that one is what they did with it. */}
            <Link className="es-btn es-hero__btn" to="/spell-bee/sessions">
              Sessions
            </Link>
            {/* Admin only, because only an Admin may save it (SETTINGS_WRITE).
                An Organiser owns the word list; which contests run at all is
                the platform's decision, not a contest's -- and a button that
                opens a panel whose Save always answers 403 is worse than no
                button. */}
            {role === 'admin' && (
              <button
                type="button"
                className="es-btn es-hero__btn"
                onClick={() => setConfiguring(true)}
              >
                Configure
              </button>
            )}
            {/* Last and filled: the only one of the three that changes the
              word list, and the only one worth finding without looking. */}
            <Button variant="primary" onClick={() => setImporting(true)}>
              Upload Excel
            </Button>
          </div>
        </div>
      </header>

      {/* Above the add form and the table, because it is about the
          whole list rather than any row in it, and because the moment it
          matters is just after an upload -- which happens from the button
          directly above. */}
      <AudioProgress />

      <AddWord />

      <WordFilterBar
        filters={filters}
        setFilter={setFilter}
        reset={reset}
        isFiltered={isFiltered}
        speaker={speaker}
        withMeaning={withMeaning}
        setWithMeaning={setWithMeaning}
        classes={allClasses.data?.data?.class_numbers ?? []}
      />

      {words.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(words.error, 'The word list could not be loaded.')}{' '}
          <button type="button" className="es-linkBtn" onClick={() => void words.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <WordTable
            words={rows}
            speaker={speaker}
            withMeaning={withMeaning}
            onEdit={setEditing}
            onRemove={setRemoving}
            /* Only when there is no Pager. Past one page the Pager says
               "Showing 1-20 of 769 words", which is this line with the
               range as well -- printing both put two counts an inch
               apart, disagreeing in wording and agreeing in nothing. */
            footer={
              words.isPending || rows.length === 0 || total > PAGE_SIZE
                ? null
                : `Showing ${rows.length.toLocaleString('en-IN')} of ${total.toLocaleString(
                    'en-IN',
                  )} ${total === 1 ? 'word' : 'words'}`
            }
            empty={
              words.isPending ? (
                'Loading…'
              ) : isFiltered ? (
                <span>
                  No words match these filters.{' '}
                  <button type="button" className="es-linkBtn" onClick={reset}>
                    Clear them
                  </button>
                  .
                </span>
              ) : (
                'No words yet. Add one above, or upload a spreadsheet.'
              )
            }
          />

          {total > PAGE_SIZE && (
            <Pager
              page={filters.page}
              pageSize={PAGE_SIZE}
              total={total}
              itemLabel="words"
              onPageChange={(page) => setFilter({ page })}
            />
          )}
        </>
      )}

      <ConfigureScopes open={configuring} onClose={() => setConfiguring(false)} />

      <EditWord word={editing} onClose={() => setEditing(null)} />
      <ImportWords open={importing} onClose={() => setImporting(false)} />

      <ConfirmModal
        open={removing !== null}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void confirmRemove()}
        destructive
        loading={remove.isPending}
        title="Remove this word?"
        message={
          removing ? (
            <>
              “{removing.word}” stops being drawn in new sessions, and disappears from the examiner
              app at its next sync. Results that already used it are not affected.
            </>
          ) : null
        }
        confirmLabel={removing ? `Remove ${removing.word}` : 'Remove'}
      />
    </div>
  )
}

/**
 * The export carries the filters, so what downloads is what is on screen.
 *
 * Built by hand rather than through the client because this is an href, not
 * a fetch — see the comment at the buttons.
 */
export function exportHref(filters: ReturnType<typeof useWordFilters>['filters']): string {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q)
  if (filters.level !== null) params.set('level', String(filters.level))
  if (filters.classNumber !== null) params.set('class_number', String(filters.classNumber))
  if (filters.scope !== null) params.set('scope', filters.scope)
  const query = params.toString()
  return query ? `/api/words/export?${query}` : '/api/words/export'
}
