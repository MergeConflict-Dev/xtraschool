import { useEffect, useState } from 'react'

import type { SyncProgress as Progress } from '../../shared/sync'

/**
 * The sync loader (EX-004).
 *
 * A full word list is twelve thousand words and as many recordings, and it
 * takes minutes rather than seconds: every recording's URL is signed by its
 * own round trip on the portal side. Over that long a wait "Syncing…" is
 * indistinguishable from "frozen", and an examiner who cannot tell the
 * difference force-quits halfway and arrives at a contest holding half a
 * word list. That is the failure this component exists to prevent.
 *
 * So it shows the two things actually happening, both counting, with what
 * is left and roughly how long it will take.
 *
 * **It never invents a total.** Until the portal has said how many words are
 * coming, the bar is a moving stripe rather than a percentage. A bar that
 * fills to ninety per cent and stops there has told the examiner something
 * untrue, and the next thing they do is quit.
 */
export interface SyncProgressProps {
  progress: Progress
}

/** Thousands separators, because "12485" and "1248" look alike at a glance
 *  and the number is the whole point of the readout. */
function count(n: number): string {
  return n.toLocaleString()
}

/**
 * Roughly how much longer, in words an examiner can act on.
 *
 * Deliberately coarse. The rate wanders -- pages of plain words fly past
 * and pages carrying recordings do not -- so a figure to the second would
 * be wrong every time it changed, and watching it jump is its own kind of
 * alarming. Under a minute it says so rather than counting down.
 */
function remainingTime(done: number, total: number, elapsedMs: number): string | null {
  if (total <= 0 || done <= 0 || elapsedMs < 5000) return null
  const left = total - done
  if (left <= 0) return null

  const perItem = elapsedMs / done
  const minutes = Math.round((left * perItem) / 60_000)
  if (minutes < 1) return 'less than a minute left'
  if (minutes === 1) return 'about a minute left'
  return `about ${minutes} minutes left`
}

interface BarProps {
  label: string
  done: number
  total: number
  /** The step the engine is on right now, shown as a gentle pulse so the
   *  examiner can see which of the two is moving. */
  active: boolean
  /** "so far" when the total itself is still being discovered, so the
   *  number is not read as a promise. */
  growing?: boolean
}

function Bar({ label, done, total, active, growing }: BarProps) {
  const known = total > 0
  const percent = known ? Math.min(100, Math.round((done / total) * 100)) : 0

  return (
    <div className={`syncbar${active ? ' syncbar--active' : ''}`}>
      <div className="syncbar__line">
        <span className="syncbar__label">{label}</span>
        <span className="syncbar__count">
          {known ? `${count(done)} of ${count(total)}${growing ? ' so far' : ''}` : count(done)}
        </span>
      </div>
      <div
        className={`syncbar__track${known ? '' : ' syncbar__track--unknown'}`}
        role="progressbar"
        aria-label={label}
        // An indeterminate bar omits valuenow rather than reporting zero:
        // a screen reader saying "0 per cent" for ten minutes is the same
        // lie the stripe exists to avoid telling.
        aria-valuenow={known ? percent : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="syncbar__fill" style={known ? { width: `${percent}%` } : undefined} />
      </div>
    </div>
  )
}

export function SyncProgressPanel({ progress }: SyncProgressProps) {
  // How long this run has been going, for the estimate. The clock is read
  // in the effect rather than during render: a component whose output
  // depends on when React happened to call it is not a pure one.
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const began = Date.now()
    // The counts arrive in bursts -- a page at a time -- so the estimate
    // needs its own clock, or it would freeze between pages and look as
    // stuck as the thing it is there to reassure the examiner about.
    const timer = setInterval(() => setElapsed(Date.now() - began), 1000)
    return () => clearInterval(timer)
  }, [])

  if (progress.phase === 'done' || progress.phase === 'failed') return null

  const eta = remainingTime(progress.words, progress.wordsTotal, elapsed)

  return (
    <section className="syncpanel" aria-label="Sync progress">
      <div className="syncpanel__head">
        <span className="syncpanel__spinner" aria-hidden="true" />
        <div className="syncpanel__title">
          <strong>Syncing with the portal</strong>
          {/* Polite, not assertive: this updates every second and must not
              interrupt whatever the examiner is reading. */}
          <span className="syncpanel__hint" aria-live="polite">
            {progress.phase === 'audio' ? 'Downloading recordings' : 'Fetching words'}
            {eta ? ` — ${eta}` : null}
          </span>
        </div>
      </div>

      <Bar
        label="Words"
        done={progress.words}
        total={progress.wordsTotal}
        active={progress.phase === 'words'}
      />
      <Bar
        label="Recordings"
        done={progress.audio}
        total={progress.audioTotal}
        active={progress.phase === 'audio'}
        growing
      />

      <p className="syncpanel__note">
        Leave this open until it finishes. The words already on this computer keep working.
      </p>
    </section>
  )
}
