import type { ExamSessionOut } from '@extraschool/api-client'
import { BeeIllustration, Pager } from '@extraschool/ui'
import { useState } from 'react'
import { Link } from 'react-router'

import { errorMessage } from '../api/client'
import { SessionDetail } from '../spellbee/SessionDetail'
import { SessionFilterBar } from '../spellbee/SessionFilterBar'
import { SessionTable } from '../spellbee/SessionTable'
import {
  SESSION_PAGE_SIZE,
  sessionsExportHref,
  useSessionFilters,
} from '../spellbee/sessionFilters'
import { useSessions } from '../spellbee/useSessions'

/**
 * PT-043. What the examiners' laptops uploaded.
 *
 * Read-only, and there is no action on this screen that creates a row: a
 * session appears when an app finishes a contest and syncs. That shapes the
 * empty state, which has to distinguish "nothing has been run yet" from
 * "nothing matches these filters" -- the first is a fact about the season
 * and the second is a filter somebody left on.
 */
export function Sessions() {
  const { filters, setFilter, reset, isFiltered } = useSessionFilters()
  const sessions = useSessions(filters)
  const [open, setOpen] = useState<ExamSessionOut | null>(null)

  const rows = sessions.data?.data ?? []
  const total = sessions.data?.meta?.total ?? 0

  return (
    <div className="es-page">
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
            <h1>Sessions</h1>
            <p className="es-hero__lede">Contests the examiner app has uploaded</p>
          </div>
        </div>

        <div className="es-hero__bar">
          <p className="es-hero__note">
            <Link className="es-linkBtn" to="/spell-bee">
              Back to the word list
            </Link>
          </p>

          <div className="es-hero__actions">
            {/*
              Plain links, not fetch-and-blob. The endpoint answers with a
              file and the request is same-origin, so the cookie goes with
              it and the browser's own download handles the rest --
              including the name from Content-Disposition, which a blob URL
              loses.

              Two downloads rather than a checkbox beside one: the per-word
              sheet is a different question ("which words were too hard")
              and has a much lower row ceiling, so offering it as a
              modifier on the first would hide a refusal behind a tick box.
            */}
            <a className="es-btn es-hero__btn" href={sessionsExportHref(filters, false)} download>
              Export Excel
            </a>
            <a className="es-btn es-hero__btn" href={sessionsExportHref(filters, true)} download>
              Export with words
            </a>
          </div>
        </div>
      </header>

      <SessionFilterBar
        filters={filters}
        setFilter={setFilter}
        reset={reset}
        isFiltered={isFiltered}
      />

      {sessions.isError ? (
        <p className="es-notice" role="alert">
          {errorMessage(sessions.error, 'The sessions could not be loaded.')}{' '}
          <button type="button" className="es-linkBtn" onClick={() => void sessions.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <SessionTable
            sessions={rows}
            onOpen={setOpen}
            /* Only when there is no Pager. Past one page the Pager already
               says "Showing 1-20 of 64 sessions", and printing both put two
               counts an inch apart that agreed on nothing but the total. */
            footer={
              sessions.isPending || rows.length === 0 || total > SESSION_PAGE_SIZE
                ? null
                : `Showing ${rows.length.toLocaleString('en-IN')} of ${total.toLocaleString(
                    'en-IN',
                  )} ${total === 1 ? 'session' : 'sessions'}`
            }
            empty={
              sessions.isPending ? (
                'Loading…'
              ) : isFiltered ? (
                <span>
                  No sessions match these filters.{' '}
                  <button type="button" className="es-linkBtn" onClick={reset}>
                    Clear them
                  </button>
                  .
                </span>
              ) : (
                'No sessions yet. They appear here once an examiner finishes a contest and the app syncs.'
              )
            }
          />

          {total > SESSION_PAGE_SIZE && (
            <Pager
              page={filters.page}
              pageSize={SESSION_PAGE_SIZE}
              total={total}
              itemLabel="sessions"
              onPageChange={(page) => setFilter({ page })}
            />
          )}
        </>
      )}

      <SessionDetail session={open} onClose={() => setOpen(null)} />
    </div>
  )
}
