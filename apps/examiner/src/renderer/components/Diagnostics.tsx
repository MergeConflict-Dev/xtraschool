import { useEffect, useState } from 'react'

import { Button, Card, Pill, toast } from '@extraschool/ui'

import type { LogInfo } from '../../shared/ipc'

/**
 * Logs and crash reporting, where an examiner can reach them (EX-014).
 *
 * "Send logs" saves a file rather than uploading one. There is no endpoint to
 * upload to -- nothing in the portal plan owns one -- and inventing a silent
 * upload would be worse than not having it: an examiner would press a button,
 * see a tick, and have no idea what left the building. A file they can see,
 * open and attach is the honest version, and it is what support was going to
 * ask them for anyway.
 *
 * The reporting pill is here because "is this app sending anything anywhere?"
 * should be answerable by looking, not by reading a document. On a build with
 * no DSN it says Off, which is the truthful answer and today always the
 * right one.
 */
export function Diagnostics() {
  const [info, setInfo] = useState<LogInfo | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.examiner.getLogInfo().then(setInfo, () => {
      // The card simply does not appear. A diagnostics panel that reports
      // its own failure to load is noise in front of a real problem.
    })
  }, [])

  if (!info) return null

  const save = async () => {
    setSaving(true)
    try {
      const result = await window.examiner.exportLogs()
      if (result.saved) {
        toast(`Logs saved to ${result.path}`, { tone: 'success', duration: 8000 })
      } else if (result.reason === 'failed') {
        toast(`Could not save the logs: ${result.detail}`, { tone: 'error' })
      }
      // Cancelled says nothing. They closed the dialog; they know.
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card title="Logs and diagnostics" subtitle="EX-014 — crash reporting and logs">
      <dl className="shell__facts">
        <dt>Log file</dt>
        <dd className="shell__path">{info.path}</dd>
      </dl>

      <p className="shell__muted">
        Warnings and errors from this computer, kept across the last few runs. Save a copy to send
        to support — addresses and Windows user names are removed first.
      </p>

      <div className="shell__row">
        <Button size="sm" loading={saving} onClick={() => void save()}>
          Save logs…
        </Button>
        <Button variant="secondary" size="sm" onClick={() => void window.examiner.openLogsFolder()}>
          Open logs folder
        </Button>
        <Pill tone={info.reporting ? 'accent' : 'neutral'}>
          {info.reporting ? 'Crash reporting on' : 'Crash reporting off'}
        </Pill>
      </div>
    </Card>
  )
}
