import { useCallback, useEffect, useRef, useState } from 'react'

import {
  BeeIllustration,
  Button,
  Card,
  ConfirmModal,
  Pill,
  Toaster,
  toast,
  useTheme,
} from '@extraschool/ui'

import type { AuthState } from '../shared/auth'
import type {
  ClassChoice,
  Level,
  PoolCounts,
  SessionSetup as Setup,
  SessionSummary,
  SessionView,
} from '../shared/exam'
import { SCOPE_LABEL } from '../shared/exam'
import type { AppInfo, StorageStatus } from '../shared/ipc'
import type { AllowedScopes } from '../shared/settings'
import { Diagnostics } from './components/Diagnostics'
import { ProfileMenu } from './components/ProfileMenu'
import { ThemeSwitch } from './components/ThemeSwitch'
import { UpdateBanner } from './components/UpdateBanner'
import logoUrl from '../../../../assets/logo-wordmark.png'
import { PreFlight } from './screens/PreFlight'
import { useNewWords } from './hooks/useNewWords'
import { useSync } from './hooks/useSync'
import { SessionSetup } from './screens/SessionSetup'
import { Home } from './screens/Home'
import { SessionDone } from './screens/SessionDone'
import { SignIn } from './screens/SignIn'
import { LevelIntro } from './screens/LevelIntro'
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
  // The audio cache has no other way out: a recording is named for the text
  // it says, so a corrected word orphans its file rather than replacing it.
  const [confirmingReset, setConfirmingReset] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [session, setSession] = useState<SessionView | null>(null)
  /**
   * The level whose intro has not been shown yet, or null.
   *
   * Tracked rather than derived from the session, because "has this round
   * been introduced" is not a fact about the session -- an examiner who
   * switches to Round 2 by hand and back again should not sit through the
   * Round 1 slide a second time.
   */
  const [introFor, setIntroFor] = useState<Level | null>(null)
  const [summary, setSummary] = useState<SessionSummary | null>(null)
  const [counts, setCounts] = useState<PoolCounts | null>(null)
  // The classes the setup screen is showing counts for. Held here because
  // the counts are fetched here and the two must not drift apart.
  const [setupClass, setSetupClass] = useState<ClassChoice>('1')
  // 'home' is the screen an examiner lands on; 'setup' is EX-007's.
  const [view, setView] = useState<'home' | 'setup' | 'preflight' | 'diagnostics'>('home')
  // Held between setup and the stage: EX-017's card stands in the
  // middle, and the choice has to survive it.
  const [pending, setPending] = useState<Setup | null>(null)
  // EX-017's checklist is advice, and advice repeated before every session
  // is advice nobody reads. Shown until it is acknowledged once, then
  // reachable from the setup screen when somebody wants it again.
  // The setup screen's own counts, narrowed to the class it is showing.
  // Kept apart from `counts` above: one answers "what is on this computer",
  // the other "what will this session draw from".
  const [setupCounts, setSetupCounts] = useState<PoolCounts | null>(null)
  /**
   * Which contests the portal allows, or null while it is being asked.
   *
   * Asked on the way into setup and again before every next student,
   * rather than once at launch: a laptop is open all evening, and the
   * answer can change between two children. A session is run on a video
   * call, so the request is on a connection the exam already depends on.
   */
  const [allowedScopes, setAllowedScopes] = useState<AllowedScopes | null>(null)
  const [syncTick, setSyncTick] = useState(0)
  const [checklistSeen, setChecklistSeen] = useState(true)
  const [forceChecklist, setForceChecklist] = useState(false)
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

  // Read once per launch. Defaults to true so the card does not flash in
  // front of an examiner who acknowledged it months ago while the answer is
  // still in flight.
  useEffect(() => {
    if (auth?.status !== 'signed-in') return
    window.examiner.hasSeenChecklist().then(setChecklistSeen, () => setChecklistSeen(false))
  }, [auth])

  /**
   * Opens setup, asking the portal what may be run on the way in.
   *
   * The counts and the scopes are fetched together because the screen
   * cannot be right without both: one decides which chips exist, the
   * other what each of them holds.
   */
  const openSetup = useCallback(
    (choice: ClassChoice) => {
      setSetupCounts(null)
      setAllowedScopes(null)
      window.examiner.getPoolCounts(choice).then(setSetupCounts, fail)
      // Never rejects. main/settings.ts answers with the last known value
      // rather than failing, so there is no error path to handle here.
      void window.examiner.getAllowedScopes().then(setAllowedScopes)
      setView('setup')
    },
    [fail],
  )

  /** Starts the chosen session and shows the stage, or returns to setup. */
  const startSession = useCallback(async (setup: Setup) => {
    const result = await window.examiner.startSession(setup)
    if (result.ok) {
      setSession(result.value)
      setIntroFor(result.value.level)
      setView('home')
    } else {
      setView('setup')
    }
  }, [])

  // Held here rather than in the word list, because EX-007's setup screen
  // reads the same numbers and two readers would eventually disagree about
  // how many words a scope has.
  // Every class, because this is what the word-list screen reports and what
  // gates `Set up a session`. Filtering these by the class the setup screen
  // happens to be showing made a freshly synced list read as empty.
  const refreshCounts = useCallback(() => {
    window.examiner.getPoolCounts(null).then(setCounts, fail)
  }, [fail])

  // Declared after refreshCounts because it calls it: the two were the
  // other way round and tripped the temporal dead zone.
  const sync = useSync(() => {
    refreshCounts()
    // Tells the word list to reload the page it is showing, and the badge
    // to re-count. Both are downstream of a sync that started in the bar.
    setSyncTick((n) => n + 1)
  })

  // paused reads sync.syncing, so it comes last of the three.
  const newWords = useNewWords({ paused: session !== null || sync.syncing })

  // Sync once when the app opens, signed in, with no session running.
  //
  // An examiner opens this app at the start of a morning, and the word list
  // they are about to use is whatever the last sync left behind. Leaving
  // that to a button means the one person who forgets to press it runs a
  // contest on a stale list, and nothing on screen says so.
  //
  // A ref rather than state: this must happen once per launch, and state
  // would re-run it on every re-render that changed `sync`. Guarded on
  // `session` too, because the main process refuses to sync during one --
  // correctly, the pool must not change under a child mid-contest.
  const syncedOnStart = useRef(false)

  useEffect(() => {
    if (auth?.status !== 'signed-in' || session !== null) return
    if (syncedOnStart.current) return
    syncedOnStart.current = true
    // Quiet: it speaks up only if the list actually changed. Offline says
    // nothing at all, which is the normal state of a laptop in a hall.
    void sync.run({ quiet: true })
  }, [auth, session, sync])

  useEffect(() => {
    // Asked again rather than assumed to be zero: a word can be added
    // between the sync finishing and this running, and a badge that cleared
    // itself would hide it until the next minute.
    if (syncTick > 0) newWords.refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncTick])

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
    if (introFor !== null) {
      return (
        <>
          <LevelIntro
            scope={session.scope}
            level={introFor}
            wordsPerLevel={session.wordsPerLevel}
            onStart={() => setIntroFor(null)}
          />
          <Toaster />
        </>
      )
    }

    return (
      <>
        <Stage
          session={session}
          onChange={(next) => {
            // The only place a level changes without the examiner asking is
            // Round 1 running out its round, and that is where Round 2 gets
            // introduced. Compared against what is on screen rather than
            // flagged by the session, so a switch the examiner made by hand
            // is introduced too -- it is the same slide, read for the same
            // reason, whoever caused it.
            if (next.level !== session.level) setIntroFor(next.level)
            setSession(next)
          }}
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
          <span className="shell__mark">
            <BeeIllustration size={30} />
          </span>
          <div>
            {/* The wordmark carries the brand; the line under it says which
                app this is. The two were the other way round, which made
                every ExtraSchool app look like a different product. */}
            <img className="shell__logo" src={logoUrl} alt="ExtraSchool" width={520} height={95} />
            <span>Spell Bee · Examiner app</span>
          </div>
        </div>

        <div className="shell__row">
          {/* In the bar, not on the home screen, so it is reachable from
              every screen. Refused outright while a session is running:
              the pool must not change under a child mid-contest, which the
              main process enforces too. */}
          <Button
            className="shell__sync"
            loading={sync.syncing}
            disabled={session !== null}
            title={session !== null ? 'Not while a session is running' : undefined}
            onClick={() => void sync.run()}
          >
            {newWords.pending > 0 && !sync.syncing && (
              <span className="words__dot" aria-hidden="true" />
            )}
            {newWords.pending > 0 && !sync.syncing ? `Sync ${newWords.pending} new` : 'Sync words'}
          </Button>

          {/* Beside Sync, because it is the other thing that changes what
              the laptop holds, and because the two fail in opposite
              directions: Sync fetches what is missing, this discards what
              is stale. Refused during a session for the same reason Sync
              is -- the first word after it is a synthesis rather than a
              file, and a hall is not where to find that out. */}
          <Button
            className="shell__sync"
            disabled={session !== null || resetting}
            loading={resetting}
            title={session !== null ? 'Not while a session is running' : undefined}
            onClick={() => setConfirmingReset(true)}
          >
            Reset audio
          </Button>

          {/* Out in the bar rather than inside the menu: appearance is
              flipped by the hour as the light in a hall changes, and a
              switch shows which one you are in as well as offering the
              other. A menu line reading "Dark appearance" did neither. */}
          <ThemeSwitch
            dark={theme === 'dark'}
            onToggle={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          />

          {/* Everything about the person, behind one control. The bar had
              five things in it and only one of them -- Sync -- is touched
              during a session. */}
          <ProfileMenu
            examiner={auth.examiner}
            device={auth.device}
            onSignOut={() => void signOut(false)}
            signingOut={signingOut}
          />
        </div>
      </header>

      {/* Not while a session is running -- the stage replaces this whole
          shell, so there is nowhere for it to appear -- and not on the
          summary either. That screen is the gap between two children, when
          an examiner's next move is "Next student"; a button that quits
          the app does not belong beside it. */}
      {!summary && <UpdateBanner />}

      {summary ? (
        <SessionDone
          summary={summary}
          onNextStudent={async () => {
            /*
             * Checked before the next child, because this button is the
             * one path that skips setup entirely.
             *
             * It reuses the ended session's scope, so without this an
             * examiner who had been running National all evening would go
             * on running it after the portal turned it off -- and the
             * screen that would have said so is the screen this button
             * exists to avoid. Sent to setup instead, which is where the
             * choice now has to be made again.
             */
            const allowed = await window.examiner.getAllowedScopes()
            if (!allowed.scopes.includes(summary.scope)) {
              toast(
                `${SCOPE_LABEL[summary.scope]} is no longer being run. Choose a contest for the next student.`,
                { tone: 'warning' },
              )
              setAllowedScopes(allowed)
              setSummary(null)
              openSetup(summary.classChoice)
              return
            }

            // Same settings, straight into the next child: between
            // students is the one moment an examiner has no time at all.
            // Every child starts the round the examiner set up, at its
            // first word -- nothing of the last session carries over.
            setSummary(null)
            await window.examiner
              .startSession({
                scope: summary.scope,
                // The configured level, not the one the last child
                // reached. Read off the ended session, a student moved up
                // early and stopped there handed Round 2 to the next
                // child, who then never sat Round 1 at all.
                startLevel: summary.startLevel,
                // The next child is in the same class as the last one.
                classChoice: summary.classChoice,
                // Round 1's length is no longer carried across, because it
                // is no longer a choice: main applies the competition's ten
                // whatever this sends. `summary.wordsPerLevel` still records
                // what the session that just ended actually ran.
              })
              .then((result) => {
                if (result.ok) {
                  setSession(result.value)
                  setIntroFor(result.value.level)
                } else setView('setup')
              })
          }}
          onChangeSettings={() => {
            setSummary(null)
            setView('setup')
          }}
          onHome={() => {
            setSummary(null)
            setView('home')
            // The session that just ended uploaded its words on this
            // screen, and home is where the sync state and the word
            // counts are read. Stale numbers there are the ones an
            // examiner checks at the end of the night.
            refreshCounts()
          }}
        />
      ) : (
        <>
          {view === 'home' && (
            <Home
              counts={counts}
              // Fetched on entry rather than held: the class picker starts
              // where it was left, and its counts must match it.
              onSetUpSession={() => openSetup(setupClass)}
              sync={sync}
              newWords={newWords}
              onDiagnostics={() => setView('diagnostics')}
            />
          )}

          {view === 'setup' && (
            <SessionSetup
              allowed={allowedScopes}
              counts={setupCounts}
              classChoice={setupClass}
              onClassChange={(value) => {
                setSetupClass(value)
                setSetupCounts(null)
                window.examiner.getPoolCounts(value).then(setSetupCounts, fail)
              }}
              onChosen={(setup) => {
                setPending(setup)
                // The display check is a refusal, not advice, so a machine
                // that cannot hide the card still goes through PreFlight
                // however many sessions have been run on it.
                const mustCheck = info !== null && !info.supportsContentProtection
                if (checklistSeen && !mustCheck) {
                  void startSession(setup)
                  return
                }
                setView('preflight')
              }}
              onShowChecklist={() => {
                setForceChecklist(true)
                setView('preflight')
              }}
              onBack={() => setView('home')}
            />
          )}

          {view === 'preflight' && (
            <PreFlight
              info={info}
              onBack={() => {
                setForceChecklist(false)
                setView('setup')
              }}
              onStart={() => {
                void window.examiner.acknowledgeChecklist().then(
                  () => setChecklistSeen(true),
                  () => {
                    // A flag that failed to save is not worth blocking a
                    // session for; it just means the card appears again.
                  },
                )
                if (forceChecklist) {
                  setForceChecklist(false)
                  setView('setup')
                  return
                }
                if (!pending) return
                void startSession(pending)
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
                <Button variant="secondary" onClick={() => setView('home')}>
                  ← Back
                </Button>
              </div>
            </main>
          )}
        </>
      )}

      {/* Says what goes and what happens next, rather than asking whether
          the examiner is sure -- which is a question nobody can answer
          without the sentence this one is supposed to give them. */}
      <ConfirmModal
        open={confirmingReset}
        onCancel={() => setConfirmingReset(false)}
        onConfirm={() => {
          setConfirmingReset(false)
          setResetting(true)
          void window.examiner
            .resetAudio()
            .then((removed) => {
              toast.success(
                removed === 0
                  ? 'There was no saved audio to remove.'
                  : `Removed ${removed} saved ${removed === 1 ? 'recording' : 'recordings'}. Each word is spoken again the next time it is asked.`,
              )
            })
            .catch(() => toast.error('The saved audio could not be removed.'))
            .finally(() => setResetting(false))
        }}
        title="Remove all saved audio"
        message="Every recording saved on this computer is deleted. Nothing else goes: the word list, the pronunciations and any session waiting to upload all stay. Each word is spoken again, and saved again, the first time it is asked in a session."
        confirmLabel="Remove all saved audio"
        destructive
        loading={resetting}
      />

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
