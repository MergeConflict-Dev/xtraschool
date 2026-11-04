import { useEffect, useState } from 'react'

import { Button, Card, Pill, Toaster, toast, useTheme } from '@extraschool/ui'

import type { AppInfo } from '../shared/ipc'

/**
 * EX-001's renderer: enough to prove the three things the scaffold exists to
 * prove, and nothing beyond them.
 *
 *   1. packages/ui renders here exactly as it does in the portal
 *   2. the contextBridge round-trip works, typed end to end
 *   3. the Windows build check reaches the UI, so EX-017 has somewhere to go
 *
 * EX-009 replaces all of it with the student stage.
 */
export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { theme, setTheme } = useTheme()

  useEffect(() => {
    window.examiner.getAppInfo().then(setInfo, (err: unknown) => {
      setError(String(err))
    })
  }, [])

  return (
    <div className="shell">
      <header className="shell__bar">
        <div className="shell__brand">
          <span className="shell__mark" aria-hidden="true" />
          <div>
            <strong>Spell Bee Examiner</strong>
            <span>ExtraSchool</span>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
        </Button>
      </header>

      <main className="shell__main">
        <Card title="Scaffold" subtitle="EX-001 — main, preload, renderer">
          {error && <p className="shell__error">IPC failed: {error}</p>}

          {!info && !error && <p className="shell__muted">Asking the main process…</p>}

          {info && (
            <>
              <dl className="shell__facts">
                <dt>Version</dt>
                <dd>{info.version}</dd>
                <dt>Electron</dt>
                <dd>{info.electron}</dd>
                <dt>Chromium</dt>
                <dd>{info.chrome}</dd>
                <dt>Windows</dt>
                <dd>
                  {info.release} (build {info.build})
                </dd>
              </dl>

              <div className="shell__row">
                <Pill tone={info.supportsContentProtection ? 'success' : 'danger'}>
                  {info.supportsContentProtection
                    ? 'Content protection supported'
                    : 'Windows too old for content protection'}
                </Pill>
                <Button
                  size="sm"
                  onClick={() => toast('The design system is shared with the portal')}
                >
                  Test a toast
                </Button>
              </div>
            </>
          )}
        </Card>
      </main>

      <Toaster />
    </div>
  )
}
