import type { StudentRef, StudentRowOut } from '@extraschool/api-client'
import { Button, ConfirmModal, Pill, SlideOver, toast } from '@extraschool/ui'
import { useState } from 'react'

import { errorMessage } from '../api/client'
import { SearchBox } from '../filters/SearchBox'
import type { Opened } from './EntryGrid'
import { useEntry, useEntryActions, useSheet, useStudentSearch } from './useEntries'

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

const JOINED: Record<string, string> = {
  code: 'Labelled sheet',
  position: 'Followed the labelled sheet in the scan',
  person: 'Given to this student by a person',
  filename: 'Matched by its file name',
}

/**
 * PT-014's detail: one submission, or one loose page, and what can be done.
 */
export function EntryDetail({
  evaluationId,
  opened,
  mayChange,
  onOpen,
  onClose,
}: {
  evaluationId: string
  opened: Opened | null
  mayChange: boolean
  onOpen: (opened: Opened) => void
  onClose: () => void
}) {
  return opened?.kind === 'sheet' ? (
    <SheetView
      evaluationId={evaluationId}
      sheetId={opened.id}
      mayChange={mayChange}
      onClose={onClose}
    />
  ) : (
    <EntryView
      evaluationId={evaluationId}
      entryId={opened?.id ?? null}
      mayChange={mayChange}
      onOpen={onOpen}
      onClose={onClose}
    />
  )
}

function EntryView({
  evaluationId,
  entryId,
  mayChange,
  onOpen,
  onClose,
}: {
  evaluationId: string
  entryId: string | null
  mayChange: boolean
  onOpen: (opened: Opened) => void
  onClose: () => void
}) {
  const detail = useEntry(evaluationId, entryId)
  const { removeEntry, keepEntry } = useEntryActions(evaluationId)
  const [confirm, setConfirm] = useState<'remove' | 'keep' | null>(null)
  const entry = detail.data?.data
  const others = entry?.others ?? []

  async function act() {
    if (!entry || !confirm) return
    try {
      if (confirm === 'remove') {
        await removeEntry.mutateAsync(entry.id)
        toast.success(`Removed that submission of ${entry.student.name}.`)
        onClose()
      } else {
        await keepEntry.mutateAsync(entry.id)
        toast.success(`Kept this one. ${entry.student.name} now has one submission.`)
      }
    } catch (error) {
      toast.error(errorMessage(error, 'That could not be done. Try again.'))
    }
    setConfirm(null)
  }

  return (
    <>
      <SlideOver
        open={entryId !== null}
        onClose={onClose}
        width="wide"
        title={entry?.student.name ?? 'Submission'}
        description={
          entry
            ? `${entry.student.reg_no} · ${entry.student.class_label} · ${entry.student.school}`
            : 'Loading…'
        }
        footer={
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      >
        {detail.isError && (
          <p className="es-notice" role="alert">
            {errorMessage(detail.error, 'This submission could not be loaded.')}
          </p>
        )}
        {entry && (
          <div className="es-entry">
            {others.length > 0 && (
              <div className="es-entry__warn" role="note">
                <p>
                  <strong>{entry.student.name}</strong> has {others.length + 1} submissions. Look at
                  each and keep the right one.
                </p>
                <ul>
                  {others.map((other, index) => (
                    <li key={other.id}>
                      <button
                        type="button"
                        className="es-linkBtn"
                        onClick={() => onOpen({ kind: 'entry', id: other.id })}
                      >
                        Open the other submission{others.length > 1 ? ` ${index + 1}` : ''}
                      </button>{' '}
                      <span className="es-muted">
                        · {other.sheet_count} {other.sheet_count === 1 ? 'sheet' : 'sheets'} · read{' '}
                        {WHEN.format(new Date(other.created_at))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="es-facts">
              <div>
                <dt>File</dt>
                <dd>{entry.filename}</dd>
              </div>
              <div>
                <dt>Sheets</dt>
                <dd>{entry.sheet_count}</dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{entry.student.state}</dd>
              </div>
              <div>
                <dt>Read</dt>
                <dd>{WHEN.format(new Date(entry.created_at))}</dd>
              </div>
            </dl>

            {mayChange && (
              <div className="es-panelActions">
                {others.length > 0 && (
                  <Button variant="primary" onClick={() => setConfirm('keep')}>
                    Keep this one
                  </Button>
                )}
                <Button variant="danger" onClick={() => setConfirm('remove')}>
                  Remove submission
                </Button>
              </div>
            )}

            <ol className="es-entry__pages">
              {entry.pages.map((page) => (
                <li key={page.id}>
                  <figure>
                    <img
                      src={page.image_url}
                      alt={`Page ${page.page_number} of ${entry.filename}`}
                      loading="lazy"
                      decoding="async"
                    />
                    <figcaption>
                      <span className="es-mono">Page {page.page_number}</span>
                      <span>{JOINED[page.joined_by ?? ''] ?? ''}</span>
                      {page.joined_by === 'position' && (
                        <Pill tone="neutral">Check it is theirs</Pill>
                      )}
                    </figcaption>
                  </figure>
                </li>
              ))}
            </ol>
          </div>
        )}
      </SlideOver>

      <ConfirmModal
        open={confirm !== null}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void act()}
        destructive={confirm === 'remove'}
        loading={removeEntry.isPending || keepEntry.isPending}
        title={confirm === 'keep' ? 'Keep this submission?' : 'Remove this submission?'}
        confirmLabel={confirm === 'keep' ? 'Keep this one' : 'Remove'}
        message={
          confirm === 'keep'
            ? `${entry?.student.name ?? 'The student'}'s other ${others.length === 1 ? 'submission is' : `${others.length} submissions are`} removed, with their sheets.`
            : 'Its sheets are removed with it. The student will show as having nothing uploaded unless they have another submission.'
        }
      />
    </>
  )
}

function SheetView({
  evaluationId,
  sheetId,
  mayChange,
  onClose,
}: {
  evaluationId: string
  sheetId: string
  mayChange: boolean
  onClose: () => void
}) {
  const detail = useSheet(evaluationId, sheetId)
  const { assignSheet, removeSheet } = useEntryActions(evaluationId)
  const [search, setSearch] = useState('')
  const [throwing, setThrowing] = useState(false)
  const found = useStudentSearch(evaluationId, search)
  const sheet = detail.data?.data
  const loose = sheet?.entry_id === null
  // A student's file, named by register number, that matched nobody. It
  // is given to a student whole, every page of it.
  const byName = sheet?.match_by === 'filename'
  const filePages = sheet?.file_pages ?? 1

  async function give(student: Pick<StudentRef, 'id' | 'name'>) {
    try {
      await assignSheet.mutateAsync({ sheetId, studentId: student.id })
      toast.success(`Given to ${student.name}.`)
      onClose()
    } catch (error) {
      toast.error(errorMessage(error, 'That could not be done. Try again.'))
    }
  }

  async function throwAway() {
    try {
      await removeSheet.mutateAsync(sheetId)
      toast.success('Page thrown away.')
      onClose()
    } catch (error) {
      toast.error(errorMessage(error, 'That could not be done. Try again.'))
    }
    setThrowing(false)
  }

  return (
    <>
      <SlideOver
        open
        onClose={onClose}
        width="wide"
        title={
          sheet
            ? byName
              ? `No match for ${sheet.reg_no ?? sheet.filename}`
              : sheet.reading === 'unknown_student'
                ? `Label says ${sheet.reg_no ?? '?'}`
                : 'No label found'
            : 'Page'
        }
        description={
          sheet
            ? byName
              ? `${sheet.filename} · ${filePages} ${filePages === 1 ? 'page' : 'pages'}`
              : `${sheet.filename} · page ${sheet.page_number}`
            : 'Loading…'
        }
        footer={
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      >
        {detail.isError && (
          <p className="es-notice" role="alert">
            {errorMessage(detail.error, 'This page could not be loaded.')}
          </p>
        )}
        {sheet && (
          <div className="es-entry">
            <p className="es-entry__why">
              {byName
                ? `Its file name, ${sheet.filename}, is not a register number in this contest's student master. Check the name for a typo, or give it to its student below${filePages > 1 ? `: all ${filePages} pages of the file go together` : ''}. If the student is added to the master later, it finds them by itself.`
                : sheet.reading === 'unknown_student'
                  ? `Its label names ${sheet.reg_no ?? 'a REG NO'}, which is not in this contest's student master. It may be a student added after the master was uploaded, or a label from another contest.`
                  : sheet.reading === 'foreign'
                    ? 'It carries a QR code that is not an ExtraSchool label.'
                    : 'No ExtraSchool label was found on it. The label may be missing, covered or too faint to read, or this may be a continuation sheet whose labelled sheet did not come first.'}
            </p>

            {mayChange && loose && (
              <section className="es-assign">
                <h3 className="es-panelHeading">
                  {byName ? 'Give the file to a student' : 'Give it to a student'}
                </h3>
                {sheet.previous_student && !byName && (
                  <div className="es-assign__hint">
                    <p>
                      The page before this one went to{' '}
                      <strong>{sheet.previous_student.name}</strong> (
                      {sheet.previous_student.reg_no}).
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={assignSheet.isPending}
                      onClick={() => sheet.previous_student && void give(sheet.previous_student)}
                    >
                      Give to {sheet.previous_student.name}
                    </Button>
                  </div>
                )}
                <SearchBox
                  value={search}
                  onSearch={setSearch}
                  placeholder="Find a student by name, REG NO or school"
                  label="Find a student"
                />
                {search.trim().length >= 2 && (
                  <ul className="es-assign__results">
                    {(found.data?.data ?? []).map((match: StudentRowOut) => (
                      <li key={match.id}>
                        <span className="es-assign__who">
                          <strong>{match.name}</strong>
                          <span className="es-muted">
                            {match.reg_no} · {match.class_label} · {match.school}
                          </span>
                        </span>
                        <span className="es-muted es-assign__has">
                          {match.entries === 0
                            ? 'Nothing uploaded yet'
                            : `${match.entries} ${match.entries === 1 ? 'submission' : 'submissions'}`}
                        </span>
                        <Button
                          size="sm"
                          loading={assignSheet.isPending}
                          onClick={() => void give(match)}
                        >
                          Give
                        </Button>
                      </li>
                    ))}
                    {found.data && found.data.data.length === 0 && (
                      <li className="es-muted">Nobody in the master matches.</li>
                    )}
                  </ul>
                )}
              </section>
            )}

            <figure className="es-entry__single">
              <img
                src={sheet.image_url}
                alt={`Page ${sheet.page_number} of ${sheet.filename}`}
                decoding="async"
              />
            </figure>

            {mayChange && loose && (
              <div className="es-panelActions">
                <Button variant="danger" onClick={() => setThrowing(true)}>
                  Throw this page away
                </Button>
              </div>
            )}
          </div>
        )}
      </SlideOver>

      <ConfirmModal
        open={throwing}
        onCancel={() => setThrowing(false)}
        onConfirm={() => void throwAway()}
        destructive
        loading={removeSheet.isPending}
        title="Throw this page away?"
        confirmLabel="Throw away"
        message="For a blank page, a cover sheet or a test scan. It is no longer counted anywhere."
      />
    </>
  )
}
