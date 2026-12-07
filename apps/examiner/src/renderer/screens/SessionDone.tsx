import { useCallback, useEffect, useState } from 'react'

import { BeeIllustration, Button, Card, Pill, toast } from '@extraschool/ui'

import { classChoiceLabel, LEVELS, type SessionSummary } from '../../shared/exam'
import type { UploadState } from '../../shared/sync'

/**
 * What the session came to (EX-012).
 *
 * Per-level counts, the words with their play counts, Next student, Change
 * settings, Copy results, and the upload.
 *
 * **The session is already saved before this screen exists.** EX-008 writes
 * each word at the moment it is played, so nothing here is responsible for
 * not losing it -- which is why the upload can fail quietly and be retried
 * later rather than blocking an examiner who has another child waiting.
 * That is the whole shape of this screen: the result is safe, the delivery
 * is best-effort, and the next student can start immediately.
 */

const SCOPE_LABEL = {
  national: 'National Level',
  state: 'State Level',
  both: 'National + State',
} as const

export interface SessionDoneProps {
  summary: SessionSummary
  /**
   * Same scope and level, straight into the next child.
   *
   * May take a moment: the portal is asked whether this session's contest
   * is still being run before the next child starts. The button shows that
   * rather than looking ignored.
   */
  onNextStudent: () => void | Promise<void>
  /** Back to setup, to change scope or level. */
  onChangeSettings: () => void
  /**
   * Out of the session loop entirely.
   *
   * The other two ways off this screen both lead back into a session --
   * one starts it, the other configures it -- so an examiner who has
   * finished for the evening had nowhere to go but the window's close
   * button. That is also where the word list and the sync state live, and
   * "did everything upload?" is the last question of the night.
   */
  onHome: () => void
}

/**
 * The summary as a spreadsheet row per word.
 *
 * CSV rather than the screen's layout, because what happens to this is that
 * somebody pastes it into Excel beside the other children's. Quoted and
 * escaped: a meaning contains commas, and one unquoted comma shifts every
 * column after it.
 */
/**
 * Did this level show transcriptions rather than play the words?
 *
 * Asked of the words rather than of the session's scope, the same way the
 * stage asks it: the word is what carries the evidence, and a summary that
 * decided from the scope would mislabel a session whose words say otherwise.
 */
function wasReadingRound(words: readonly { phonetic: string | null }[]): boolean {
  return words.some((word) => word.phonetic !== null)
}

function toCsv(summary: SessionSummary): string {
  const escape = (value: string | number): string => {
    const text = String(value)
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }

  // Pronunciation has a column of its own rather than sharing the meaning's.
  // In the national first round the meaning is never shown to anybody and
  // the transcription is the whole question, so a sheet without it does not
  // record what the child was actually asked.
  const rows = [['Level', 'Order', 'Word', 'Pronunciation', 'Meaning', 'Plays']]
  for (const level of LEVELS) {
    for (const [index, word] of summary.asked[level].entries()) {
      rows.push([
        String(level),
        String(index + 1),
        word.word,
        word.phonetic ?? '',
        word.meaning ?? '',
        String(word.plays),
      ])
    }
  }

  // CRLF: this is opened in Excel on Windows, which is the only consumer.
  return rows.map((row) => row.map(escape).join(',')).join('\r\n')
}

function uploadMessage(state: UploadState | null, busy: boolean): string {
  if (busy) return 'Sending to the portal…'
  if (state === null) return ''
  if (state.uploaded) return 'Sent to the portal.'
  if (state.attempts === 0) return 'Saved on this computer. Not sent yet.'
  return `Saved on this computer. Could not send it yet (${state.attempts} ${
    state.attempts === 1 ? 'try' : 'tries'
  }); it will be retried.`
}

export function SessionDone({
  summary,
  onNextStudent,
  onChangeSettings,
  onHome,
}: SessionDoneProps) {
  const { counts } = summary
  const [starting, setStarting] = useState(false)
  const [upload, setUpload] = useState<UploadState | null>(null)
  // Starts true because the upload is attempted the moment this screen
  // opens. Setting it inside the effect instead is a cascading render,
  // and a first frame that claims nothing is happening when it is.
  const [sending, setSending] = useState(true)

  const refresh = useCallback(() => {
    window.examiner.getUploadState(summary.id).then(setUpload, () => {})
  }, [summary.id])

  // Tried once when the screen opens. Not on a timer and not blocking:
  // the result is already on disk, and an examiner with a child waiting
  // should not be watching a spinner for the portal's benefit.
  useEffect(() => {
    let cancelled = false
    window.examiner.uploadSession(summary.id).then(
      () => {
        if (cancelled) return
        setSending(false)
        refresh()
      },
      () => {
        if (cancelled) return
        setSending(false)
        refresh()
      },
    )
    return () => {
      cancelled = true
    }
  }, [summary.id, refresh])

  const retry = async () => {
    setSending(true)
    const outcome = await window.examiner.uploadSession(summary.id)
    setSending(false)
    refresh()
    if (!outcome.ok) {
      toast(
        outcome.reason === 'offline'
          ? 'Still no connection. It stays on this computer and will be sent later.'
          : 'The portal could not take it yet. It will be retried.',
        { tone: 'warning' },
      )
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(toCsv(summary))
      toast('Results copied. Paste them into a spreadsheet.', { tone: 'success' })
    } catch {
      // Clipboard access can be refused, and an examiner told nothing would
      // paste an empty cell and not know why.
      toast('This computer would not let the app use the clipboard.', { tone: 'error' })
    }
  }

  return (
    <main className="shell__main">
      <header className="done__hero">
        <Hexagons />
        <span className="done__hero-icon">
          <BeeIllustration size={56} />
          <span className="done__tick" aria-hidden="true">
            ✓
          </span>
        </span>
        <div className="done__hero-body">
          <span className="done__eyebrow">Spell Bee · Session</span>
          <h1>Session complete</h1>
          <p className="done__facts">
            {/* First, because it is what tells two of these printouts
                apart. The counts below are the same shape for every
                class, and an examiner copying results for four classes
                in an evening has nothing else here to go on. */}
            <span className="done__fact">{classChoiceLabel(summary.classChoice)}</span>
            <span className="done__fact">{SCOPE_LABEL[summary.scope]} words</span>
            <span className="done__fact">
              {summary.durationMinutes} {summary.durationMinutes === 1 ? 'minute' : 'minutes'}
            </span>
          </p>

          <div className="done__actions">
            <Button
              variant="primary"
              size="lg"
              loading={starting}
              disabled={starting}
              onClick={() => {
                // Awaited so a slow portal cannot be pressed twice into two
                // sessions, which the engine refuses with "already running"
                // -- a confusing thing to read between two children.
                setStarting(true)
                void Promise.resolve(onNextStudent()).finally(() => setStarting(false))
              }}
            >
              Next student →
            </Button>
            <Button variant="secondary" size="lg" onClick={onChangeSettings}>
              Change settings
            </Button>
            <Button variant="secondary" size="lg" onClick={() => void copy()}>
              Copy results
            </Button>
            {/* Last, because it is the one that leaves. The three before
                it all lead back into a session, and an examiner reads
                this row left to right looking for the next child. */}
            <Button variant="secondary" size="lg" onClick={onHome}>
              Home
            </Button>
          </div>
        </div>
      </header>

      <div className="done__counts">
        <div className="done__stat done__stat--lead">
          <b>{counts.total}</b>
          <span>Words in total</span>
        </div>
        <div className="done__stat">
          <b>{counts.level1}</b>
          <span>Asked in Round 1</span>
        </div>
        <div className="done__stat">
          <b>{counts.level2}</b>
          <span>Asked in Round 2</span>
        </div>
        <div className="done__stat">
          <b>{counts.replays}</b>
          <span>Replays</span>
        </div>
      </div>

      <Card title="This session" subtitle={uploadMessage(upload, sending)}>
        <div className="shell__row">
          <Pill tone={upload?.uploaded ? 'success' : 'warning'}>
            {upload?.uploaded ? 'Sent' : 'On this computer'}
          </Pill>
          {upload && !upload.uploaded && (
            <Button size="sm" variant="secondary" loading={sending} onClick={() => void retry()}>
              Try again
            </Button>
          )}
          {upload && upload.pending > 0 && (
            <span className="shell__muted">
              {upload.pending} earlier {upload.pending === 1 ? 'session' : 'sessions'} also waiting
            </span>
          )}
        </div>
        <p className="shell__muted">
          The result is saved here as it happens, so nothing is lost if this computer or the network
          fails. Sending it to the portal can wait.
        </p>
      </Card>

      {LEVELS.map((level) => {
        const words = summary.asked[level]
        const reading = wasReadingRound(words)
        return words.length === 0 ? null : (
          <Card key={level} title={`Level ${level}`} subtitle={`${words.length} words`}>
            <table className="done__table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Word</th>
                  {reading && <th>Pronunciation</th>}
                  <th>Meaning</th>
                  <th>Plays</th>
                </tr>
              </thead>
              <tbody>
                {summary.asked[level].map((word, index) => (
                  <tr key={word.seq}>
                    <td>{index + 1}</td>
                    <td className="done__word">{word.word}</td>
                    {reading && (
                      <td className="done__phonetic" lang="en-fonipa">
                        {word.phonetic ?? '—'}
                      </td>
                    )}
                    <td className="done__meaning">{word.meaning ?? '—'}</td>
                    <td>{word.plays}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )
      })}
    </main>
  )
}

export { toCsv }

function Hexagons() {
  return (
    <svg className="done__pattern" viewBox="0 0 200 120" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        <polygon points="60,4 84,18 84,46 60,60 36,46 36,18" />
        <polygon points="108,4 132,18 132,46 108,60 84,46 84,18" />
        <polygon points="132,46 156,60 156,88 132,102 108,88 108,60" />
        <polygon points="84,46 108,60 108,88 84,102 60,88 60,60" />
      </g>
    </svg>
  )
}
