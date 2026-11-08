import { Button, Card, Pill } from '@extraschool/ui'

import { LEVELS, type SessionSummary } from '../../shared/exam'

/**
 * What the session came to.
 *
 * EX-012 owns this screen properly: Next student (same settings), Change
 * settings, Copy results (CSV), and the upload to the portal with retry. This
 * is the four counts and the words, which is what EX-008 produces and what
 * has to be readable before any of that is worth building.
 */

const SCOPE_LABEL = {
  national: 'National',
  state: 'State',
  both: 'National + State',
} as const

export interface SessionDoneProps {
  summary: SessionSummary
  onDone: () => void
}

export function SessionDone({ summary, onDone }: SessionDoneProps) {
  const { counts } = summary

  return (
    <main className="shell__main">
      <h1 className="done__title">Session complete</h1>
      <p className="done__lede">
        {SCOPE_LABEL[summary.scope]} words · {summary.durationMinutes}{' '}
        {summary.durationMinutes === 1 ? 'minute' : 'minutes'}
      </p>

      <div className="done__counts">
        <div>
          <b>{counts.level1}</b>
          <span>Asked in Level 1</span>
        </div>
        <div>
          <b>{counts.level2}</b>
          <span>Asked in Level 2</span>
        </div>
        <div>
          <b>{counts.total}</b>
          <span>Words in total</span>
        </div>
        <div>
          <b>{counts.replays}</b>
          <span>Replays</span>
        </div>
      </div>

      {LEVELS.map((level) => {
        const words = summary.asked[level]
        return (
          <Card
            key={level}
            title={`Level ${level}`}
            actions={
              words.length > 0 ? (
                <Pill tone="success">
                  {words.length} {words.length === 1 ? 'word' : 'words'} asked
                </Pill>
              ) : (
                <Pill tone="neutral">Not used in this session</Pill>
              )
            }
          >
            {words.length > 0 && (
              <table className="done__table">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Word</th>
                    <th scope="col">Meaning</th>
                    <th scope="col">Plays</th>
                  </tr>
                </thead>
                <tbody>
                  {words.map((word, index) => (
                    <tr key={word.seq}>
                      <td>{index + 1}</td>
                      <td className="done__word">{word.word}</td>
                      <td className="done__meaning">{word.meaning ?? '—'}</td>
                      <td>{word.plays}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        )
      })}

      <Card>
        <p className="shell__muted">
          The session is already saved on this computer. Uploading it to the portal, and the rest of
          this screen, is EX-012.
        </p>
        <div className="shell__row">
          <Button variant="primary" onClick={onDone}>
            Done
          </Button>
        </div>
      </Card>
    </main>
  )
}
