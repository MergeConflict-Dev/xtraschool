import type { WordOut } from '@extraschool/api-client'
import { BeeIllustration, Button, ConfirmModal, Pager, toast } from '@extraschool/ui'
import { useState } from 'react'

import { errorMessage } from '../api/client'
import { AddWord } from '../spellbee/AddWord'
import { EditWord } from '../spellbee/EditWord'
import { ImportWords } from '../spellbee/ImportWords'
import { PAGE_SIZE, useWordFilters } from '../spellbee/filters'
import { useSpeaker } from '../spellbee/useSpeak'
import { useRemoveWord, useWords } from '../spellbee/useWords'
import { WordFilterBar } from '../spellbee/WordFilters'
import { WordTable } from '../spellbee/WordTable'

/** DESIGN.md 3.11. The word list the examiner app syncs from. */
export function SpellBee() {
  const { filters, setFilter, reset, isFiltered } = useWordFilters()
  const words = useWords(filters)
  const speaker = useSpeaker()
  const remove = useRemoveWord()

  const [withMeaning, setWithMeaning] = useState(false)
  const [editing, setEditing] = useState<WordOut | null>(null)
  const [removing, setRemoving] = useState<WordOut | null>(null)
  const [importing, setImporting] = useState(false)

  const rows = words.data?.data ?? []
  const total = words.data?.meta?.total ?? 0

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
            <p className="es-hero__lede">
              {words.isPending
                ? 'Loading the word list…'
                : `${total.toLocaleString('en-IN')} ${total === 1 ? 'word' : 'words'}${
                    isFiltered ? ' match these filters' : ' on the list'
                  }.`}
            </p>
          </div>
        </div>

        <div className="es-hero__actions">
          <Button variant="primary" onClick={() => setImporting(true)}>
            Upload Excel
          </Button>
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
        </div>
      </header>

      <AddWord />

      <WordFilterBar
        filters={filters}
        setFilter={setFilter}
        reset={reset}
        isFiltered={isFiltered}
        speaker={speaker}
        withMeaning={withMeaning}
        setWithMeaning={setWithMeaning}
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
