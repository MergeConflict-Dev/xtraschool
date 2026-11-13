import { Button, initials } from '@extraschool/ui'
import { useEffect, useRef, useState } from 'react'

import type { Device, Examiner } from '../../shared/auth'

/**
 * The examiner's own account, behind one control in the top bar.
 *
 * Who you are, which computer this is, and the way out. Nothing else: the
 * appearance switch sits in the bar beside this, where its state is visible
 * without opening anything, and signing out *everywhere* is a rare,
 * destructive thing that belongs on the diagnostics card rather than one
 * slip of the mouse away from the ordinary sign-out.
 *
 * The device is named because it is the examiner's own answer to "is this
 * the laptop my organiser can see?".
 *
 * Mirrors the portal's account menu (`.es-account`) in behaviour and shape,
 * deliberately: the same people use both, and an examiner who learns the
 * avatar in the portal should not have to learn a second thing here.
 */

export interface ProfileMenuProps {
  examiner: Examiner
  device: Device
  onSignOut: () => void
  signingOut: boolean
}

export function ProfileMenu({ examiner, device, onSignOut, signingOut }: ProfileMenuProps) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  // Close on an outside click and on Escape. Both, because a menu that only
  // closes on Escape traps a mouse user and one that only closes on a click
  // traps a keyboard user.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="shell__account" ref={wrap}>
      <button
        type="button"
        className="shell__account-button"
        onClick={() => setOpen((it) => !it)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Account: ${examiner.name}`}
      >
        <span className="shell__avatar" aria-hidden="true">
          {initials(examiner.name)}
        </span>
        <span className="shell__account-who">
          <span className="shell__account-name">{examiner.name}</span>
          <span className="shell__account-sub">Examiner</span>
        </span>
        <span className="shell__account-chevron" aria-hidden="true">
          &#9662;
        </span>
      </button>

      {open && (
        <div className="shell__menu" role="menu">
          <div className="shell__menu-head">
            <span className="shell__avatar shell__avatar--lg" aria-hidden="true">
              {initials(examiner.name)}
            </span>
            <div className="shell__menu-id">
              <strong>{examiner.name}</strong>
              <span>{examiner.email}</span>
            </div>
          </div>

          <dl className="shell__menu-facts">
            <dt>This computer</dt>
            <dd>{device.name}</dd>
            <dt>Platform</dt>
            <dd>{device.platform}</dd>
          </dl>

          {/* The one action in here, so it is shaped like one: the design
              system's button, full width, rather than a line of text that
              looked like the labels above it. */}
          <div className="shell__menu-out">
            <Button
              variant="primary"
              size="lg"
              block
              role="menuitem"
              loading={signingOut}
              onClick={() => {
                setOpen(false)
                onSignOut()
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
