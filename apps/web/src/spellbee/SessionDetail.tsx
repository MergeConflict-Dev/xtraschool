import type { ExamSessionOut } from '@extraschool/api-client'
import { Button, Pill, SlideOver } from '@extraschool/ui'

import { errorMessage } from '../api/client'
import { duration } from './SessionTable'
import { useSession } from './useSessions'

interface Props {
  /** The row that was clicked, or null when the panel is shut. */
  session: ExamSessionOut | null
  onClose: () => void
}

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

const CLOCK = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' })

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="es-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

/**
 * One contest, word by word.
 *
 * The header reads from the row that was clicked rather than waiting for
 * the fetch, so the panel opens with the examiner's name and the totals
 * already on it. Only the transcript below has to load, which is the part
 * nobody can know in advance.
 *
 * The words are the text the laptop read out, not a lookup against the
 * list as it stands now: a word edited or withdrawn since the contest must
 * not change what the transcript says was asked.
 */
export function SessionDetail({ session, onClose }: Props) {
  const detail = useSession(session?.id ?? null)
  const words = detail.data?.data.words_asked ?? []

  return (
    <SlideOver
      open={session !== null}
      onClose={onClose}
      title={session ? `${session.examiner.name}` : 'Session'}
      description={
        session
          ? `${WHEN.format(new Date(session.started_at))} · ran for ${duration(
              session.duration_seconds,
            )}`
          : undefined
      }
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {session && (
        <>
          <dl className="es-facts">
            <Fact label="Scope" value={<Pill>{session.scope}</Pill>} />
            <Fact label="Started at level" value={session.started_level} />
            <Fact label="Words asked" value={session.words} />
            <Fact label="Replays" value={session.plays} />
            {/* The laptop, as device.json knows it. Worth showing: "which
                machine was this run on" is the first question when a
                result is queried, and it is the only identifier that
                survives the device record being revoked. */}
            <Fact label="Device" value={<code className="es-mono">{session.device_id}</code>} />
          </dl>

          <h3 className="es-panelHeading">Words asked</h3>

          {detail.isPending ? (
            <p className="es-muted">Loading…</p>
          ) : detail.isError ? (
            <p className="es-notice" role="alert">
              {errorMessage(detail.error, 'The transcript could not be loaded.')}{' '}
              <button type="button" className="es-linkBtn" onClick={() => void detail.refetch()}>
                Try again
              </button>
            </p>
          ) : words.length === 0 ? (
            /* A real outcome, not an error: an examiner opened a contest
               and closed it again without asking anything. The report lists
               the session precisely so this can be seen. */
            <p className="es-muted">No words were asked in this session.</p>
          ) : (
            <ol className="es-transcript">
              {words.map((word) => (
                <li key={word.seq} className="es-transcript__row">
                  <span className="es-transcript__seq">{word.seq}</span>
                  <span className="es-transcript__word">{word.word}</span>
                  <span className="es-transcript__meta">
                    <Pill>L{word.level}</Pill>
                    {/* Replays are the signal worth reading down this
                        column: a word played four times is one the child
                        could not catch, which is what makes a word too
                        hard rather than merely wrong. */}
                    {word.plays > 0 && (
                      <span className="es-transcript__plays">
                        {word.plays} {word.plays === 1 ? 'replay' : 'replays'}
                      </span>
                    )}
                    <span className="es-transcript__at">
                      {CLOCK.format(new Date(word.asked_at))}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </SlideOver>
  )
}
