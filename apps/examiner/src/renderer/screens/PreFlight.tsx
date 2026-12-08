import { useState } from 'react'

import { Button, Card } from '@extraschool/ui'

import type { AppInfo } from '../../shared/ipc'
import { PREFLIGHT_PHRASE } from '../../shared/tts'
import { useWordAudio } from '../hooks/useWordAudio'

/**
 * Before you share your screen (EX-017), DESIGN.md 4.4a.
 *
 * This card stands between setup and the stage because the app is not the
 * call. The examiner is already on Teams or Zoom and about to share, and
 * everything that can go wrong with that goes wrong silently.
 *
 * **One check is not advice.** Below Windows 10 build 19041,
 * `setContentProtection` degrades without saying so: the examiner card does
 * not disappear from the share, it becomes a black rectangle sitting over
 * the stage, which the examiner cannot see and the students can. There is no
 * safe way to run a session on such a machine, so this refuses rather than
 * warns -- a session that starts wrong cannot be un-shown to the children
 * watching.
 *
 * **The other three are advice**, and the examiner is the better judge of
 * their own machine. The start button stays plain until all three are
 * ticked but is never disabled: somebody who runs four of these a week does
 * not need to tick boxes about a laptop they know.
 */

export interface PreFlightProps {
  info: AppInfo | null
  onStart: () => void
  onBack: () => void
}

/** A word worth hearing: long enough to tell whether the output is right. */
/**
 * Not a word from the list, and not an id.
 *
 * It used to call `play('preflight-test', TEST_WORD)`, which asked main for
 * a word with that id — there is none, so the check could never tick on any
 * machine. The text argument it passed had done nothing since Piper replaced
 * the system voice.
 */
const TEST_WORD = PREFLIGHT_PHRASE

export function PreFlight({ info, onStart, onBack }: PreFlightProps) {
  const audio = useWordAudio()
  const [heard, setHeard] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [card, setCard] = useState(false)

  // Read before the card is drawn. A machine that cannot hide the overlay
  // has no safe session on it at all, so there is nothing to tick.
  if (info && !info.supportsContentProtection) {
    return (
      <main className="shell__main">
        <Card title="This computer can't hide the examiner card">
          <p className="preflight__stop">
            Windows needs the May 2020 update or later. On this version the card would show as a
            black box to everyone watching.
          </p>
          <p className="shell__muted">
            Ask your organiser for a different computer, or update Windows and reopen the app.
          </p>
          <p className="shell__muted">
            This computer reports Windows {info.release} (build {info.build}).
          </p>
          <div className="setup__actions">
            <Button variant="secondary" onClick={onBack}>
              ← Back
            </Button>
          </div>
        </Card>
      </main>
    )
  }

  const ticks = [heard, sharing, card].filter(Boolean).length

  return (
    <main className="shell__main">
      <Card
        title="Before you share your screen"
        subtitle={`${ticks} of 3 checked — you can start whenever you are ready`}
      >
        <ol className="preflight__list">
          <li data-done={heard || undefined}>
            <div className="preflight__head">
              <span className="preflight__tick" aria-hidden="true">
                {heard ? '✓' : ''}
              </span>
              <strong>Sound</strong>
            </div>
            <p>
              The student hears nothing unless the device you are sharing is the one playing. Play a
              word and check you can hear it where the call can.
            </p>
            {/*
              No output-device picker. DESIGN.md 4.4a asks for one, and it
              cannot be built here: enumerateDevices() only labels devices
              after microphone permission, which security.ts denies on
              purpose. A dropdown of blank entries is worse than none, so
              this points at the place that does work.
            */}
            <p className="shell__muted">
              To change the output device, use the speaker icon in the Windows taskbar.
            </p>
            <div className="shell__row">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  audio.say(TEST_WORD, { onStart: () => setHeard(true) })
                }}
              >
                Play a test word
              </Button>
              {audio.speaking && <span className="shell__muted">Playing…</span>}
            </div>
          </li>

          <li data-done={sharing || undefined}>
            <div className="preflight__head">
              <span className="preflight__tick" aria-hidden="true">
                {sharing ? '✓' : ''}
              </span>
              <strong>Share system audio</strong>
            </div>
            <p>Share the whole screen, with the sound option turned on:</p>
            <ul className="preflight__platforms">
              <li>
                <strong>Zoom</strong> — tick <em>Share sound</em> in the share window.
              </li>
              <li>
                <strong>Teams</strong> — turn on <em>Include computer sound</em>.
              </li>
            </ul>
            <Button size="sm" variant="secondary" onClick={() => setSharing(true)}>
              Done that
            </Button>
          </li>

          <li data-done={card || undefined}>
            <div className="preflight__head">
              <span className="preflight__tick" aria-hidden="true">
                {card ? '✓' : ''}
              </span>
              <strong>The examiner card</strong>
            </div>
            {/*
              This said "not built yet" long after EX-010 shipped. The screen
              whose whole job is to prevent a leak was telling examiners the
              word would not be on their screen at all, moments before it
              appeared there -- and an examiner who believed it had no reason
              to think about where that window was sitting.
            */}
            <p>
              It opens by itself when the session starts: a small window with the word, its spelling
              and its meaning. Windows keeps it out of the share, so the students see the stage and
              not the card.
            </p>
            <p>
              Drag it anywhere — the whole card is the handle, and the corners resize it. If you
              have a second screen, the stage offers a button to send it there.
            </p>
            <p className="shell__muted">
              The stage says so if the card is ever not hidden. On this computer it should never say
              that; if it does, stop sharing.
            </p>
            <Button size="sm" variant="secondary" onClick={() => setCard(true)}>
              Understood
            </Button>
          </li>
        </ol>

        <div className="setup__actions">
          <Button variant="secondary" onClick={onBack}>
            ← Back
          </Button>
          <Button
            // Plain until all three are ticked, but never disabled: an
            // examiner who runs four of these a week does not need to tick
            // boxes about a laptop they know.
            variant={ticks === 3 ? 'primary' : 'secondary'}
            onClick={onStart}
          >
            {ticks === 3 ? 'Everything checks out — start' : 'Start the session'}
          </Button>
        </div>
      </Card>
    </main>
  )
}
