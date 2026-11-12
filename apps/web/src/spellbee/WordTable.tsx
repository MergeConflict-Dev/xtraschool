import type { WordOut } from '@extraschool/api-client'
import { Button, Card, Pill, Table, type Column } from '@extraschool/ui'

import { spokenText, type Speaker } from './useSpeak'

interface Props {
  words: readonly WordOut[]
  speaker: Speaker
  withMeaning: boolean
  onEdit: (word: WordOut) => void
  onRemove: (word: WordOut) => void
  empty: React.ReactNode
}

const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

/** DESIGN.md 3.11: play, word, meaning, level, class and scope pills, date, Edit / Remove. */
export function WordTable({ words, speaker, withMeaning, onEdit, onRemove, empty }: Props) {
  const columns: Column<WordOut>[] = [
    {
      key: 'play',
      header: <span className="es-sr-only">Play</span>,
      width: '52px',
      render: (word) => (
        <button
          type="button"
          className="es-play"
          aria-label={`Play ${word.word}`}
          aria-pressed={speaker.speakingId === word.id}
          disabled={!speaker.supported}
          onClick={(event) => {
            event.stopPropagation()
            if (speaker.speakingId === word.id) {
              speaker.cancel()
              return
            }
            speaker.speak(word.id, spokenText(word.word, word.meaning, withMeaning), word.audio_url)
          }}
        >
          <span aria-hidden="true">{speaker.speakingId === word.id ? '■' : '▶'}</span>
        </button>
      ),
    },
    {
      key: 'word',
      header: 'Word',
      sortable: true,
      render: (word) => (
        <span className="es-word">
          {word.word}
          {/*
            A level 2 word with no meaning cannot be run: the examiner reads
            the meaning out after the first play. Flagged in the list rather
            than discovered on stage, which is where EX-006 flags it too.
          */}
          {word.level === 2 && !word.meaning && (
            <Pill tone="warning" className="es-word__flag">
              Needs a meaning
            </Pill>
          )}
        </span>
      ),
    },
    {
      key: 'meaning',
      header: 'Meaning',
      render: (word) => word.meaning ?? <span className="es-dash">—</span>,
    },
    {
      key: 'level',
      header: 'Level',
      width: '92px',
      render: (word) => (
        <Pill tone={word.level === 2 ? 'accent' : 'neutral'}>Level {word.level}</Pill>
      ),
    },
    {
      key: 'class',
      header: 'Class',
      width: '92px',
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
      width: '104px',
      render: (word) => <Pill tone="neutral">{SCOPE_LABEL[word.scope]}</Pill>,
    },
    {
      key: 'audio',
      header: 'Audio',
      width: '96px',
      render: (word) =>
        word.has_audio ? (
          <Pill tone="success">Recorded</Pill>
        ) : (
          <span className="es-dash" title="PT-039 generates the recordings">
            —
          </span>
        ),
    },
    {
      key: 'created_at',
      header: 'Added',
      width: '120px',
      sortable: true,
      render: (word) => DATE.format(new Date(word.created_at)),
    },
    {
      key: 'actions',
      header: <span className="es-sr-only">Actions</span>,
      width: '150px',
      render: (word) => (
        <div className="es-rowActions">
          <Button
            variant="ghost"
            size="sm"
            onClick={(event) => {
              event.stopPropagation()
              onEdit(word)
            }}
          >
            Edit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="es-rowActions__remove"
            onClick={(event) => {
              event.stopPropagation()
              onRemove(word)
            }}
          >
            Remove
          </Button>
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
    </Card>
  )
}

const SCOPE_LABEL: Record<WordOut['scope'], string> = {
  national: 'National',
  state: 'State',
  both: 'Both',
}
