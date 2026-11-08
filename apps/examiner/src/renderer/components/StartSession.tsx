import { useEffect, useState } from 'react'

import { Button, Card, Select } from '@extraschool/ui'

import type { Level, PoolCounts, Scope, SessionView } from '../../shared/exam'

/**
 * Enough of a setup screen to start a session, and no more.
 *
 * EX-007 is the real one: scope chips with per-level counts, start-level
 * option cards, the "how it works" list. It depends on EX-006, which depends
 * on EX-004, which is blocked on PT-042 -- so the proper screen cannot be
 * built yet, and the engine underneath it would otherwise be unreachable by
 * hand. This card goes away when EX-007 arrives.
 */

const SCOPES: { value: Scope; label: string }[] = [
  { value: 'both', label: 'National + State' },
  { value: 'national', label: 'National' },
  { value: 'state', label: 'State' },
]

export interface StartSessionProps {
  onStarted: (session: SessionView) => void
}

export function StartSession({ onStarted }: StartSessionProps) {
  const [counts, setCounts] = useState<PoolCounts | null>(null)
  const [scope, setScope] = useState<Scope>('both')
  const [startLevel, setStartLevel] = useState<Level>(1)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    window.examiner.getPoolCounts().then(setCounts, (err: unknown) => {
      setError(String(err))
    })
  }, [])

  const available = counts?.[scope]
  const empty = available !== undefined && available[1] === 0 && available[2] === 0

  const start = async () => {
    setBusy(true)
    setError(null)
    const result = await window.examiner.startSession({ scope, startLevel })
    setBusy(false)

    if (result.ok) onStarted(result.value)
    else setError(result.error.message)
  }

  return (
    <Card title="Run a session" subtitle="EX-008 — the exam engine, EX-009 — the stage">
      {error && <p className="shell__error">{error}</p>}

      <div className="start__row">
        <Select
          label="Scope"
          value={scope}
          onChange={(event) => {
            setScope(event.target.value as Scope)
          }}
        >
          {SCOPES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>

        <Select
          label="Start with"
          value={String(startLevel)}
          onChange={(event) => {
            setStartLevel(event.target.value === '2' ? 2 : 1)
          }}
        >
          <option value="1">Level 1 — audio only</option>
          <option value="2">Level 2 — audio and meaning</option>
        </Select>
      </div>

      <p className="shell__muted">
        {available
          ? `${available[1]} Level 1 words · ${available[2]} Level 2 words available`
          : 'Counting the words on this computer…'}
      </p>

      {empty && (
        <p className="shell__muted">
          There are no words here yet. Sync is EX-004 and is blocked on the portal; until then, run{' '}
          <code>pnpm --filter @extraschool/examiner seed:words</code> and reopen this screen.
        </p>
      )}

      <div className="shell__row">
        <Button
          variant="primary"
          loading={busy}
          disabled={counts === null || empty}
          onClick={() => void start()}
        >
          Start the session
        </Button>
      </div>
    </Card>
  )
}
