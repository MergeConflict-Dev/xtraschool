import { useEffect, useState } from 'react'

import { Button } from '@extraschool/ui'

import type { PoolCounts } from '../../shared/exam'
import type { SyncProgress } from '../../shared/sync'
import type { UseSync } from '../hooks/useSync'

/**
 * Where an examiner lands, DESIGN.md 4.3.
 *
 * Two halves of one card: what to do, and whether this machine is ready to
 * do it. Nothing else -- in particular, not the words.
 *
 * **The word list is deliberately gone.** This screen used to carry a
 * searchable, filtered, paged table of every word on the machine, and it
 * was the wrong thing to put in front of an examiner twice over. It is the
 * one screen open while a laptop faces a room, so the list was a contest's
 * answers a shoulder away from the children sitting it; and an examiner has
 * no use for it, because the words are drawn for them. What they actually
 * need to know before starting is how many words are here, whether those
 * words can be spoken, and whether the list is current. That is this screen.
 *
 * Checking which words synced is the portal's job, where there is an
 * organiser, a search box and no child in the room.
 *
 * **While a sync runs the same card becomes the progress.** A separate
 * panel above it meant the one thing the examiner was waiting on sat in a
 * second box beside a card telling them they were ready to start, which
 * they were not. One card, two states: ready, or getting ready.
 */

/** Relative while it is recent, absolute once it stops being news. */
function whenSynced(iso: string | null): string {
  if (!iso) return 'never'
  const then = new Date(iso)
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return then.toLocaleString()
}

export interface HomeProps {
  counts: PoolCounts | null
  onSetUpSession: () => void
  /** The app's single sync, shared with the top bar's button. */
  sync: UseSync
  newWords: { pending: number; refresh: () => void }
  /**
   * The diagnostics screen, if there is one to show.
   *
   * An examiner never needs it, but it is what somebody on the phone to
   * support is asked to read out, so it sits quietly at the end of the
   * screen they are already looking at.
   */
  onDiagnostics?: () => void
}

export function Home({ counts, onSetUpSession, sync, newWords, onDiagnostics }: HomeProps) {
  const total = counts ? counts.all[1] + counts.all[2] : null
  const empty = total === 0
  // Null while the counts are still being read: "no recordings missing" is
  // a promise, and it must not be made before anything has been counted.
  const silent = counts?.silent ?? null
  const failed = sync.progress?.phase === 'failed'
  // Both 'failed' and 'done' linger after the run ends, so "is a sync
  // running" is not "is there a progress object". Missing 'done' here left
  // the card reading "Getting the words ready" after a sync that had
  // finished, with a full bar and no time left.
  const running =
    sync.progress !== null && sync.progress.phase !== 'done' && sync.progress.phase !== 'failed'

  return (
    <main className="shell__main home-screen">
      {running && sync.progress ? (
        <Syncing progress={sync.progress} />
      ) : (
        <section className="home">
          <div className="home__side">
            <span className="home__eyebrow">Spell Bee sessions</span>
            <h1 className="home__title">Ready to run a session</h1>
            <p className="home__lead">
              Pick the scope and class on the next step. The words are chosen for you from the list
              on this computer.
            </p>

            <Button
              variant="primary"
              size="lg"
              className="home__start"
              onClick={onSetUpSession}
              // Nothing to draw from. Letting it be pressed only to fail on
              // the next screen is the same refusal, one step later.
              disabled={total === null || empty}
            >
              Set up a session →
            </Button>
          </div>

          <div className="home__side home__side--words">
            <span className="home__eyebrow">Words on this computer</span>
            {/* The headline number, because it is the one thing an examiner
                checks before a session: did the list arrive. An em dash while
                it is being counted rather than a zero, which would read as
                "nothing here" for as long as the query takes. */}
            <strong className="home__count">{total === null ? '—' : total.toLocaleString()}</strong>

            <p className="home__audio" data-state={audioState(silent, empty)}>
              <span className="home__audio-mark" aria-hidden="true">
                {MARK[audioState(silent, empty)]}
              </span>
              <span>{audioLine(silent, empty)}</span>
            </p>

            <div className="home__syncFoot">
              <p className="home__synced">
                {/* A failed sync says so and still says when the list was
                    last good. It used to replace that line entirely, which
                    hid the one fact that helps: whether the words on this
                    machine are yesterday's or last season's. */}
                {failed && <b className="home__failed">Could not finish. </b>}
                Last synced <b>{whenSynced(sync.state?.lastSyncedAt ?? null)}</b>
              </p>

              <Button
                variant="secondary"
                size="lg"
                className="home__sync"
                loading={sync.syncing}
                onClick={() => void sync.run()}
              >
                {newWords.pending > 0 && !sync.syncing && (
                  // The dot is what is seen from across a desk; the words are
                  // for once it has been noticed. aria-hidden because the
                  // label already says the number.
                  <span className="home__dot" aria-hidden="true" />
                )}
                <SyncIcon />
                {newWords.pending > 0 && !sync.syncing
                  ? `${newWords.pending} new ${newWords.pending === 1 ? 'word' : 'words'} — sync`
                  : 'Sync words'}
              </Button>
            </div>
          </div>
        </section>
      )}

      {onDiagnostics && (
        <p className="home__diagnostics">
          <button type="button" className="home__link" onClick={onDiagnostics}>
            Diagnostics
          </button>
        </p>
      )}
    </main>
  )
}

/**
 * The same card, while the words are still arriving.
 *
 * It replaces the ready card rather than sitting above it. The two cannot
 * both be true: a card reading "Ready to run a session" beside a bar
 * saying the words are four per cent downloaded is telling an examiner
 * something false at the moment they are deciding whether to start.
 *
 * The count sits in the same place as the finished one, so the screen does
 * not reshuffle underneath them when the sync ends -- it stops moving.
 */
function Syncing({ progress }: { progress: SyncProgress }) {
  const elapsed = useElapsed()
  const eta = remainingTime(progress.words, progress.wordsTotal, elapsed)
  const known = progress.wordsTotal > 0
  const percent = known
    ? Math.min(100, Math.round((progress.words / progress.wordsTotal) * 100))
    : 0

  return (
    <section className="home home--syncing" aria-label="Sync progress">
      <div className="home__side">
        <span className="home__eyebrow">Spell Bee sessions</span>
        <h1 className="home__title">Getting the words ready</h1>
        <p className="home__lead">
          Words and recordings are downloading from the portal. Leave this open until it finishes.
        </p>

        <div className="home__waiting">
          {/* Not a disabled button: this is where the control will be, and
              the line under it says when. A greyed-out button in a hall is
              a question nobody in the room can answer. */}
          <p className="home__locked">
            <LockIcon />
            Set up a session
          </p>
          <p className="home__note">You can set up a session as soon as the sync finishes.</p>
        </div>
      </div>

      <div className="home__side home__side--words">
        <span className="home__eyebrow">Words on this computer</span>
        <strong className="home__count">
          {progress.words.toLocaleString()}
          {/* The total counts change rows, tombstones included, so it runs
              well ahead of the words that will be left at the end. Said as
              "of N" rather than as a second headline number, because the
              one that matters is the one beside it. */}
          {known && <span className="home__of"> of {progress.wordsTotal.toLocaleString()}</span>}
        </strong>

        <div
          className={`home__track${known ? '' : ' home__track--unknown'}`}
          role="progressbar"
          aria-valuenow={known ? percent : undefined}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Words downloaded"
        >
          <div className="home__fill" style={known ? { width: `${percent}%` } : undefined} />
        </div>

        <dl className="home__stats">
          <div>
            <dt>Recordings downloaded</dt>
            <dd>{progress.audio.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Time left</dt>
            {/* Polite, not assertive: it changes every second and must not
                interrupt whatever is being read. */}
            <dd aria-live="polite">{eta ?? 'Working it out'}</dd>
          </div>
        </dl>

        <p className="home__busy">
          <span className="home__spinner" aria-hidden="true" />
          {progress.phase === 'audio' ? 'Downloading recordings' : 'Syncing with the portal'}
        </p>
      </div>
    </section>
  )
}

/**
 * How long this run has been going, for the estimate.
 *
 * The clock is read in an effect rather than during render: a component
 * whose output depends on when React happened to call it is not a pure
 * one. The counts arrive in bursts -- a page at a time -- so the estimate
 * needs its own clock, or it would freeze between pages and look as stuck
 * as the thing it is there to reassure the examiner about.
 */
function useElapsed(): number {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const began = Date.now()
    const timer = setInterval(() => setElapsed(Date.now() - began), 1000)
    return () => clearInterval(timer)
  }, [])

  return elapsed
}

/**
 * Roughly how much longer, in words an examiner can act on.
 *
 * Deliberately coarse. The rate wanders -- pages of plain words fly past
 * and pages carrying recordings do not -- so a figure to the second would
 * be wrong every time it changed, and watching it jump is its own kind of
 * alarming. Under a minute it says so rather than counting down.
 *
 * Null until there is something to go on. A guess made from four seconds
 * of data is not an estimate, it is a number that will be wrong and then
 * change, which is what teaches people to distrust the whole readout.
 */
export function remainingTime(done: number, total: number, elapsedMs: number): string | null {
  if (total <= 0 || done <= 0 || elapsedMs < 5000) return null
  const left = total - done
  if (left <= 0) return null

  const minutes = Math.round((left * (elapsedMs / done)) / 60_000)
  if (minutes < 1) return 'Less than a minute'
  if (minutes === 1) return 'About a minute'
  return `About ${minutes} minutes`
}

function LockIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  )
}

/**
 * The glyph beside the line.
 *
 * A tick is a promise and is only made once there is something to promise
 * about. An empty list gets a neutral dot: "No words yet" with a tick
 * beside it reads as approval of the emptiness.
 */
const MARK: Record<AudioState, string> = {
  counting: '·',
  ok: '✓',
  missing: '!',
}

type AudioState = 'counting' | 'ok' | 'missing'

/** Drives the glyph and the colour; the sentence below says what it means. */
function audioState(silent: number | null, empty: boolean): AudioState {
  if (silent === null || empty) return 'counting'
  return silent === 0 ? 'ok' : 'missing'
}

/**
 * What the audio line says.
 *
 * Named rather than inlined because there are three cases and the one that
 * matters is the middle one: some words will be read by the fallback voice
 * mid-session, and an examiner wants that before the hall rather than
 * during it.
 */
function audioLine(silent: number | null, empty: boolean): string {
  if (empty) return 'No words yet. Press Sync words to fetch them from the portal.'
  if (silent === null) return 'Checking recordings…'
  if (silent === 0) return 'Audio ready. Every word that is played aloud has a recording.'
  return silent === 1
    ? '1 word has no recording and will be read in the British voice.'
    : `${silent} words have no recording and will be read in the British voice.`
}

function SyncIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 7a5.5 5.5 0 0 0-9.4-3.4M2.5 9a5.5 5.5 0 0 0 9.4 3.4" />
      <path d="M13.5 2.5V7h-4M2.5 13.5V9h4" />
    </svg>
  )
}
