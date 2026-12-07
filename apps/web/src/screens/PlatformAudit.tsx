import { auditCsvUrl, useAuditFilters } from '../evaluations/useAudit'
import { type AuditFamily, AuditLog } from './EvaluationAudit'

/** The families the platform log's "what" filter offers. */
const PLATFORM_FAMILIES: readonly AuditFamily[] = [
  ['user', 'Users'],
  ['roles', 'Roles'],
  ['examiner', 'Examiner sign-ups'],
  ['device', 'Examiners’ devices'],
  ['word', 'Words'],
  ['words', 'Word imports'],
]

/**
 * SH-015. What was done outside any contest: who was added, disabled or
 * removed, whose roles changed, which examiner's laptop was signed out, and
 * every change to the Spell Bee word bank.
 *
 * A contest's own log stays on the contest. Admins only -- the route and
 * the API both say so -- because "who made whom an admin" is exactly what
 * this page exists to answer.
 */
export function PlatformAudit() {
  const { filters } = useAuditFilters()

  return (
    <div className="es-page es-platformAudit">
      <header className="es-pageHead">
        <div>
          <h1>Audit log</h1>
          <p className="es-pageHead__lede">
            Users, roles, examiners’ devices and the word bank: who changed what, and when. Lines
            can be added, never changed. A contest’s own log is on the contest.
          </p>
        </div>
        <a className="es-btn es-pageHead__cta" href={auditCsvUrl(null, filters)} download>
          Download CSV
        </a>
      </header>

      <AuditLog
        scope={null}
        families={PLATFORM_FAMILIES}
        searchPlaceholder="Person, email or word"
        empty="Nothing recorded yet. Each change to users, roles or words will be listed here."
      />
    </div>
  )
}
