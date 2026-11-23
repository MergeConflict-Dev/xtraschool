/**
 * "412 of 450 words have an Indian voice."
 *
 * Generation is invisible otherwise. A word added in the portal is spoken
 * a second or two later, but a spreadsheet of six hundred takes minutes,
 * and before this the only way to know whether it had finished was to
 * start a contest and listen for the accent.
 *
 * It stays on screen when finished rather than disappearing, because
 * "ready" is the thing somebody wants to check before a contest, and a
 * banner that is absent reads the same as a banner that has not loaded.
 */

import { useAudioProgress } from './useWords'

function count(value: number): string {
  return value.toLocaleString('en-IN')
}

export function AudioProgress() {
  const query = useAudioProgress()
  const progress = query.data?.data

  // Nothing while it is still loading, and nothing if it fails: this is a
  // reassurance, and a reassurance that cannot be given is better left
  // unsaid than shown as an error above somebody's word list.
  if (!progress) return null
  // A list with nothing to speak has nothing to report. The national
  // first round is read from a transcription, so a portal holding only
  // those words is complete with zero recordings.
  if (progress.speakable === 0) return null

  const { spoken, speakable, pending, never_played: neverPlayed, done } = progress
  const percent = Math.round((spoken / speakable) * 100)

  return (
    <section
      className={`es-audioProgress${done ? ' es-audioProgress--ready' : ''}`}
      aria-label="Indian audio"
    >
      <div className="es-audioProgress__head">
        {/* Only this changes once, at the end, so it is the one part
            worth announcing. The numbers beside it change every few
            seconds and would otherwise interrupt a screen reader
            continuously. */}
        <strong aria-live="polite">
          {done ? 'Indian audio ready' : 'Generating Indian audio'}
        </strong>
        <span className="es-audioProgress__count">
          {count(spoken)} of {count(speakable)} words
        </span>
      </div>

      <div
        className="es-audioProgress__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={speakable}
        aria-valuenow={spoken}
        aria-valuetext={`${count(spoken)} of ${count(speakable)} words`}
      >
        <div className="es-audioProgress__fill" style={{ width: `${percent}%` }} />
      </div>

      <p className="es-audioProgress__note">
        {done ? (
          <>Every word that is played aloud has both voices. Contests can start.</>
        ) : (
          <>
            {count(pending)} still to go — best to wait for this to finish before starting a
            contest. A word that is not ready yet is still asked: the examiner hears it in the
            British voice instead.
          </>
        )}
      </p>

      {/* The cards above this one count every word, and this counts only
          the ones that are played. On a list of 600 that is "480 of 480"
          sitting under a card reading 600, which looks like 120 words
          lost rather than 120 words that were never going to be
          recorded. So the difference is named. */}
      {neverPlayed > 0 && (
        <p className="es-audioProgress__note es-audioProgress__aside">
          The other {count(neverPlayed)} {neverPlayed === 1 ? 'word is' : 'words are'} the national
          Level 1 round, which is shown to the student as a transcription and never played aloud —{' '}
          {neverPlayed === 1 ? 'it needs' : 'they need'} no recording.
        </p>
      )}
    </section>
  )
}
