import type { WordOut } from '@extraschool/api-client'
import { Card, Pill, Table, type Column } from '@extraschool/ui'

import { spokenText, type Speaker } from './useSpeak'

interface Props {
  words: readonly WordOut[]
  speaker: Speaker
  withMeaning: boolean
  onEdit: (word: WordOut) => void
  onRemove: (word: WordOut) => void
  empty: React.ReactNode
  /** "Showing 10 of 769 words", under the rows. Omitted while loading. */
  footer?: React.ReactNode
}

const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor">
      <path d="M11 2.5 13.5 5 5.5 13H3v-2.5z" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor">
      <path
        d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** DESIGN.md 3.11: play, word over its meaning, level, class, scope, date, edit / remove. */
export function WordTable({ words, speaker, withMeaning, onEdit, onRemove, empty, footer }: Props) {
  const columns: Column<WordOut>[] = [
    {
      key: 'play',
      header: <span className="es-sr-only">Play</span>,
      width: '58px',
      render: (word) => (
        <button
          type="button"
          className="es-play"
          aria-label={`Play ${word.word}`}
          aria-pressed={speaker.speakingId === word.id}
          // A recording needs no synthesiser, so a browser without one can
          // still play most of this list. Disabled only where nothing at
          // all could sound.
          disabled={!speaker.supported && !word.audio_url}
          onClick={(event) => {
            event.stopPropagation()
            if (speaker.speakingId === word.id) {
              speaker.cancel()
              return
            }
            speaker.speak(word.id, {
              // What the synthesiser says when there is no recording:
              // the word, and the meaning after it where asked for.
              text: spokenText(word.word, word.meaning, withMeaning),
              src: word.audio_url ?? null,
              // What follows the recording, which says the word alone.
              tail: withMeaning ? word.meaning : null,
            })
          }}
        >
          <span aria-hidden="true">{speaker.speakingId === word.id ? '■' : '▶'}</span>
        </button>
      ),
    },
    {
      // The word and its meaning are one thing read together, not two
      // columns scanned apart: at 700 words the eye travels the list by
      // word and only drops to the meaning when it stops. Stacked, the
      // meaning gets the width it needs instead of a column's share.
      key: 'word',
      header: 'Word',
      sortable: true,
      render: (word) => (
        <div className="es-wordCell">
          <span className="es-wordCell__word">
            {word.word}
            {/*
              A level 2 word with no meaning cannot be run: the examiner
              reads the meaning out after the first play. Flagged in the
              list rather than discovered on stage, which is where EX-006
              flags it too.
            */}
            {word.level === 2 && !word.meaning && (
              <Pill tone="warning" className="es-word__flag">
                Needs a meaning
              </Pill>
            )}
          </span>
          {/*
            Beside the word, the way a dictionary prints it, rather than in
            a column of its own: only the national first round carries one,
            so a column would be empty on all but a few hundred rows of
            several thousand.
          */}
          {word.phonetic && (
            <span className="es-wordCell__phonetic" lang="en-fonipa">
              {word.phonetic}
            </span>
          )}
          <span className="es-wordCell__meaning">
            {word.meaning ?? <span className="es-dash">No meaning added</span>}
          </span>
        </div>
      ),
    },
    {
      key: 'level',
      header: 'Level',
      width: '96px',
      render: (word) => (
        <Pill tone={word.level === 2 ? 'accent' : 'neutral'}>Level {word.level}</Pill>
      ),
    },
    {
      key: 'class',
      header: 'Class',
      width: '96px',
      // A word with no class is never drawn into a session, so this is a
      // warning rather than a blank: "—" would read as "not applicable".
      render: (word) =>
        word.class_number == null ? (
          <Pill tone="warning" title="Not asked until it has a class">
            None
          </Pill>
        ) : (
          <Pill tone="neutral">Class {word.class_number}</Pill>
        ),
    },
    {
      key: 'scope',
      header: 'Scope',
      width: '96px',
      render: (word) => <span className="es-muted">{SCOPE_LABEL[word.scope]}</span>,
    },
    {
      // Audio folded in under the date. It was a column of its own holding
      // an em dash on every row, because nothing records audio any more --
      // the examiner's laptop speaks the word itself.
      key: 'created_at',
      header: 'Added',
      width: '128px',
      sortable: true,
      render: (word) => (
        <div className="es-stack">
          <span>{DATE.format(new Date(word.created_at))}</span>
          <span className="es-stack__sub">{word.has_audio ? 'Recorded' : 'No recording'}</span>
        </div>
      ),
    },
    {
      key: 'actions',
      header: <span className="es-sr-only">Actions</span>,
      width: '92px',
      render: (word) => (
        <div className="es-rowActions">
          {/* Icons, with the words kept for screen readers. Two labelled
              buttons on every row of a 700-row list is a column of prose
              that says the same thing 700 times. */}
          <button
            type="button"
            className="es-iconBtn"
            aria-label={`Edit ${word.word}`}
            onClick={(event) => {
              event.stopPropagation()
              onEdit(word)
            }}
          >
            <PencilIcon />
          </button>
          <button
            type="button"
            className="es-iconBtn es-iconBtn--danger"
            aria-label={`Remove ${word.word}`}
            onClick={(event) => {
              event.stopPropagation()
              onRemove(word)
            }}
          >
            <TrashIcon />
          </button>
        </div>
      ),
    },
  ]

  return (
    <Card flush>
      <Table
        caption="Spell Bee words"
        columns={columns}
        rows={words}
        rowKey={(word) => word.id}
        onRowClick={onEdit}
        empty={empty}
      />
      {words.length > 0 && (
        <div className="es-tableFoot">
          <span>{footer}</span>
          <span className="es-tableFoot__note">National scope includes words marked Both</span>
        </div>
      )}
    </Card>
  )
}

const SCOPE_LABEL: Record<WordOut['scope'], string> = {
  national: 'National',
  state: 'State',
}
