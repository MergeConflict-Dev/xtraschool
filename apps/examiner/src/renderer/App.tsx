import { useEffect, useState } from 'react'

import { Button, Card, Pill, Toaster, toast, useTheme } from '@extraschool/ui'

import type { AppInfo, StorageStatus } from '../shared/ipc'

/**
 * EX-001's renderer: enough to prove the three things the scaffold exists to
 * prove, and nothing beyond them.
 *
 *   1. packages/ui renders here exactly as it does in the portal
 *   2. the contextBridge round-trip works, typed end to end
 *   3. the Windows build check reaches the UI, so EX-017 has somewhere to go
 *
 * EX-002 adds the storage card. It is diagnostics, not product: an examiner
 * on the phone can read these numbers back and answer "did sync run?" and
 * "is anything waiting to upload?" without a developer present.
 *
 * EX-009 replaces all of it with the student stage.
 */
export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [storage, setStorage] = useState<StorageStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { theme, setTheme } = useTheme()

  useEffect(() => {
    const fail = (err: unknown) => {
      setError(String(err))
    }
    window.examiner.getAppInfo().then(setInfo, fail)
    window.examiner.getStorageStatus().then(setStorage, fail)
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

        {storage && (
          <Card title="Local store" subtitle="EX-002 — SQLite and secure storage">
            <dl className="shell__facts">
              <dt>Schema</dt>
              <dd>v{storage.schemaVersion}</dd>
              <dt>Words</dt>
              <dd>{storage.words}</dd>
              <dt>Sessions</dt>
              <dd>
                {storage.sessions}
                {storage.pendingUploads > 0 && ` (${storage.pendingUploads} awaiting upload)`}
              </dd>
              <dt>Database</dt>
              <dd className="shell__path">{storage.databasePath}</dd>
            </dl>

            <div className="shell__row">
              <Pill tone={storage.secureStorageAvailable ? 'success' : 'danger'}>
                {storage.secureStorageAvailable
                  ? 'Secure storage available'
                  : 'No secure storage — cannot keep a token'}
              </Pill>
              <Pill tone={storage.hasStoredToken ? 'accent' : 'neutral'}>
                {storage.hasStoredToken ? 'Token stored' : 'Not signed in'}
              </Pill>
            </div>
          </Card>
        )}
      </main>

      <Toaster />
    </div>
  )
}
