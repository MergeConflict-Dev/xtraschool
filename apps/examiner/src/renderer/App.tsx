import { useCallback, useEffect, useState } from 'react'

import { Button, Card, ConfirmModal, Pill, Toaster, toast, useTheme } from '@extraschool/ui'

import type { AuthState } from '../shared/auth'
import type { PoolCounts, SessionSetup as Setup, SessionSummary, SessionView } from '../shared/exam'
import type { AppInfo, StorageStatus } from '../shared/ipc'
import { Diagnostics } from './components/Diagnostics'
import { PreFlight } from './screens/PreFlight'
import { SessionSetup } from './screens/SessionSetup'
import { WordList } from './screens/WordList'
import { SessionDone } from './screens/SessionDone'
import { SignIn } from './screens/SignIn'
import { Stage } from './screens/Stage'

/**
 * EX-001's renderer, now behind a sign-in.
 *
 * Signed out, the whole window is the sign-in screen. Signed in, it is still
 * the scaffold: enough to prove the contextBridge round-trip works, that
 * packages/ui renders here exactly as it does in the portal, and that the
 * Windows build check reaches the UI so EX-017 has somewhere to go. The
 * storage card is diagnostics rather than product -- an examiner on the phone
 * can read these numbers back and answer "did sync run?" without a developer
 * present.
 *
 * EX-006 replaces the cards with the word list; the stage (EX-009) takes the
 * whole window while a session is running.
 */
export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [storage, setStorage] = useState<StorageStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [session, setSession] = useState<SessionView | null>(null)
  const [summary, setSummary] = useState<SessionSummary | null>(null)
  const [counts, setCounts] = useState<PoolCounts | null>(null)
  // 'words' is the screen an examiner lands on; 'setup' is EX-007's.
  const [view, setView] = useState<'words' | 'setup' | 'preflight' | 'diagnostics'>('words')
  // Held between setup and the stage: EX-017's card stands in the
  // middle, and the choice has to survive it.
  const [pending, setPending] = useState<Setup | null>(null)
  const { theme, setTheme } = useTheme()

  const fail = useCallback((err: unknown) => {
    setError(String(err))
  }, [])

  useEffect(() => {
    window.examiner.getAppInfo().then(setInfo, fail)
    window.examiner.getAuthState().then(setAuth, fail)

    // Main pushes this when a refresh is rejected, which can happen while
    // sync is running and nothing on screen asked a question.
    return window.examiner.onAuthChanged(setAuth)
  }, [fail])

  // Re-read after every sign-in and sign-out: the stored-token pill is part
  // of what this card is for, and it is wrong the moment auth changes.
  useEffect(() => {
    if (!auth) return
    window.examiner.getStorageStatus().then(setStorage, fail)
  }, [auth, fail])

  // The engine holds the session, not this component, so a reload during one
  // picks it up where it was rather than stranding a running session behind a
  // screen that has forgotten about it.
  useEffect(() => {
    if (auth?.status !== 'signed-in') return
    window.examiner.getSession().then(setSession, fail)
  }, [auth, fail])

  // Held here rather than in the word list, because EX-007's setup screen
  // reads the same numbers and two readers would eventually disagree about
  // how many words a scope has.
  const refreshCounts = useCallback(() => {
    window.examiner.getPoolCounts().then(setCounts, fail)
  }, [fail])

  useEffect(() => {
    if (auth?.status !== 'signed-in' || session) return
    refreshCounts()
  }, [auth, session, refreshCounts])

  const signOut = async (everywhere: boolean) => {
    setSigningOut(true)
    const result = await window.examiner.signOut(everywhere)
    setSigningOut(false)
    setConfirmingSignOut(false)

    if (!result.ok) {
      toast(result.error.message, { tone: 'error' })
      return
    }

    setAuth(result.value.state)
    if (everywhere && !result.value.notifiedPortal) {
      // Said plainly rather than swallowed. Someone signing out everywhere is
      // usually doing it because a computer went missing.
      toast(
        'Signed out here, but the portal could not be reached — your other computers are still signed in.',
        {
          tone: 'warning',
          duration: 8000,
        },
      )
    }
  }

  if (!auth) {
    return (
      <div className="shell">
        <main className="shell__main">
          <p className="shell__muted">{error ? `IPC failed: ${error}` : 'Starting…'}</p>
        </main>
      </div>
    )
  }

  if (auth.status === 'signed-out') {
    return (
      <>
        <SignIn device={auth.device} reason={auth.reason} onSignedIn={setAuth} />
        <Toaster />
      </>
    )
  }

  if (session) {
    return (
      <>
        <Stage
          session={session}
          onChange={setSession}
          onEnded={(ended) => {
            setSession(null)
            setSummary(ended)
          }}
        />
        <Toaster />
      </>
    )
  }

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

        <div className="shell__row">
          <div className="shell__who">
            <strong>{auth.examiner.name}</strong>
            <span>{auth.examiner.email}</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? 'Light' : 'Dark'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView(view === 'diagnostics' ? 'words' : 'diagnostics')}
          >
            {view === 'diagnostics' ? 'Words' : 'Diagnostics'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            loading={signingOut}
            onClick={() => void signOut(false)}
          >
            Sign out
          </Button>
        </div>
      </header>

      {summary ? (
        <SessionDone
          summary={summary}
          onNextStudent={() => {
            // Same scope and level, straight into the next child: between
            // students is the one moment an examiner has no time at all.
            setSummary(null)
            void window.examiner
              .startSession({
                scope: summary.scope,
                startLevel: summary.asked[1].length > 0 ? 1 : 2,
              })
              .then((result) => {
                if (result.ok) setSession(result.value)
                else setView('setup')
              })
          }}
          onChangeSettings={() => {
            setSummary(null)
            setView('setup')
          }}
        />
      ) : (
        <>
          {view === 'words' && (
            <WordList
              counts={counts}
              onSetUpSession={() => setView('setup')}
              onSynced={refreshCounts}
              sessionRunning={session !== null}
            />
          )}

          {view === 'setup' && (
            <SessionSetup
              counts={counts}
              onChosen={(setup) => {
                setPending(setup)
                setView('preflight')
              }}
              onBack={() => setView('words')}
            />
          )}

          {view === 'preflight' && (
            <PreFlight
              info={info}
              onBack={() => setView('setup')}
              onStart={() => {
                if (!pending) return
                void window.examiner.startSession(pending).then((result) => {
                  if (result.ok) {
                    setSession(result.value)
                    setView('words')
                  } else {
                    setView('setup')
                  }
                })
              }}
            />
          )}

          {view === 'diagnostics' && (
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

              <Card title="This computer" subtitle="EX-003 — sign-in and device registration">
                <dl className="shell__facts">
                  <dt>Signed in</dt>
                  <dd>{new Date(auth.since).toLocaleString()}</dd>
                  <dt>Device</dt>
                  <dd>{auth.device.name}</dd>
                  <dt>Platform</dt>
                  <dd>{auth.device.platform}</dd>
                </dl>

                <p className="shell__muted">
                  Your organiser sees this computer in the portal and can sign it out from there.
                </p>

                <div className="shell__row">
                  <Button variant="danger" size="sm" onClick={() => setConfirmingSignOut(true)}>
                    Sign out everywhere
                  </Button>
                </div>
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

              <Diagnostics />
              <div className="words__next">
                <Button variant="secondary" onClick={() => setView('words')}>
                  ← Back to the word list
                </Button>
              </div>
            </main>
          )}
        </>
      )}

      <ConfirmModal
        open={confirmingSignOut}
        onCancel={() => setConfirmingSignOut(false)}
        onConfirm={() => void signOut(true)}
        title="Sign out everywhere"
        message="Every computer signed in as you is signed out, including this one. Nothing already downloaded is deleted, and sessions waiting to upload stay on the computer they were run on."
        confirmLabel="Sign out everywhere"
        destructive
        loading={signingOut}
      />

      <Toaster />
    </div>
  )
}
