import { useEffect, useState } from 'react'

import { Button } from '@extraschool/ui'

import { refusalMessage, type UpdateReady } from '../../shared/update'

/**
 * "An update is ready" (EX-013).
 *
 * Updates download by themselves and install when the app is closed, and
 * that remains what happens if nobody touches this. The banner exists
 * because that arrangement is invisible: an examiner who closes the app at
 * four o'clock sees an installer they did not ask for, and an examiner who
 * never closes it runs an old build for a fortnight. Saying so, and
 * offering the obvious button, fixes both.
 *
 * **Not shown during a session.** The App renders the stage instead of this
 * whole shell while one is running, so there is nowhere for it to appear --
 * and `installUpdate` refuses in the main process regardless, because this
 * button quits the app and a child may be mid-word. The refusal is still
 * handled here: between the banner rendering and the button being pressed,
 * a session can have started in another window.
 *
 * Dismissal lasts until the app is reopened, and is deliberately not
 * remembered. The next launch is after an install, or after a quit that
 * installed -- either way the banner has no reason to come back, and a
 * stored "do not show me 0.1.7 again" would be a setting whose only job is
 * to hide something true.
 */
export interface UpdateBannerProps {
  /** Injected by the tests; the app leaves it alone. */
  onInstalling?: () => void
}

export function UpdateBanner({ onInstalling }: UpdateBannerProps = {}) {
  const [update, setUpdate] = useState<UpdateReady | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)

  useEffect(() => {
    // Asked as well as subscribed. The download usually finishes long
    // before anyone looks at this screen, and an event already fired is an
    // event this component will never see.
    window.examiner.getUpdateReady().then(setUpdate, () => undefined)
    return window.examiner.onUpdateDownloaded(setUpdate)
  }, [])

  if (update === null || dismissed) return null

  const install = () => {
    setInstalling(true)
    setRefused(null)
    window.examiner.installUpdate().then(
      (result) => {
        if (result.ok) {
          // Nothing follows: the app is quitting. The flag stays set so
          // the button cannot be pressed twice in the second it takes.
          onInstalling?.()
          return
        }
        setInstalling(false)
        setRefused(refusalMessage(result.reason))
      },
      () => {
        setInstalling(false)
        setRefused('The update could not be started. It will install when you close the app.')
      },
    )
  }

  return (
    <section className="updatebar" aria-label="Update available">
      <span className="updatebar__dot" aria-hidden="true" />

      <div className="updatebar__text">
        <strong className="updatebar__title">Version {update.version} is ready to install</strong>
        {/* The honest version of "Later": nothing is lost by ignoring
            this, and an examiner who knows that will ignore it at the
            right moment rather than the wrong one. */}
        <span className="updatebar__hint">
          {refused ??
            'Takes a few seconds and reopens the app. It also installs on its own when you close the app.'}
        </span>
      </div>

      <div className="updatebar__actions">
        <Button size="sm" loading={installing} disabled={installing} onClick={install}>
          Install now
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={installing}
          onClick={() => setDismissed(true)}
        >
          Later
        </Button>
      </div>
    </section>
  )
}
