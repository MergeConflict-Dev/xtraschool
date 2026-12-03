import {
  Button,
  Card,
  ConfirmModal,
  EVALUATION_PHASES,
  Pill,
  StepStrip,
  toast,
} from '@extraschool/ui'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { contestStepPath, contestSteps } from '../evaluations/contestSteps'
import { MODULE_LABEL, STATUS_LABEL, STATUS_TONE } from '../evaluations/EvaluationTable'
import { DeleteContest } from '../evaluations/DeleteContest'
import { ModuleIcon } from '../evaluations/ModuleIcon'
import { OverviewPanels, OverviewRecent } from '../evaluations/OverviewPanels'
import { StudentsBySchool, studentTotals } from '../evaluations/StudentsBySchool'
import { UploadMaster } from '../evaluations/UploadMaster'
import {
  useEvaluation,
  useFolderTree,
  useLifecycle,
  type LifecycleVerb,
} from '../evaluations/useEvaluations'

const WHEN = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

const CONFIRM: Record<LifecycleVerb, { title: string; message: string; label: string }> = {
  finalise: {
    title: 'Finalise this contest?',
    message:
      'The marks become final and the results may be published. It can be reopened if something turns out to be wrong.',
    label: 'Finalise',
  },
  archive: {
    title: 'Archive this contest?',
    message:
      'It moves out of the way and keeps everything in it. Reopen brings it back, and its name becomes free for a new contest meanwhile.',
    label: 'Archive',
  },
  reopen: {
    title: 'Reopen this contest?',
    message: 'It goes back to open, and can be worked on and edited again.',
    label: 'Reopen',
  },
}

/**
 * One contest: what it is, how it is organised, and the three things that
 * can be done to its life.
 *
 * This is the first page of the contest, not the whole of PT-037. The
 * Overview in DESIGN.md 3.5 is mostly numbers -- students, sheets uploaded,
 * marked by the AI, checked by a person -- and every one of them counts a
 * table that does not exist yet. What exists is the record (PT-003) and the
 * folder tree (PT-008), so that is what is here. Before this, opening a
 * contest from the list landed on "Not found", which reads as a broken link
 * rather than as an unbuilt screen.
 */
export function EvaluationOverview() {
  const { evaluationId = '' } = useParams()
  const { role } = useCurrentSession()
  const navigate = useNavigate()
  const evaluation = useEvaluation(evaluationId)
  const folders = useFolderTree(evaluationId)
  const lifecycle = useLifecycle(evaluationId)
  const [pending, setPending] = useState<LifecycleVerb | null>(null)
  const [uploading, setUploading] = useState(false)

  if (evaluation.isPending) {
    return <div className="es-page es-muted">Loading…</div>
  }

  if (evaluation.isError) {
    // 403 and 404 are different facts to the API and the same fact to the
    // person: this is not a contest they can open. Saying "forbidden" would
    // confirm that an id they guessed exists.
    const gone = ['not_found', 'forbidden'].includes(errorCode(evaluation.error) ?? '')
    return (
      <div className="es-page">
        <p className="es-notice" role="alert">
          {gone
            ? 'That contest does not exist, or you have not been given access to it.'
            : errorMessage(evaluation.error, 'The contest could not be loaded.')}{' '}
          <Link className="es-linkBtn" to="/evaluations">
            Back to the list
          </Link>
        </p>
      </div>
    )
  }

  const contest = evaluation.data.data
  const tree = folders.data?.data ?? []
  // A courtesy, like every role check in the portal: the API decides, and
  // answers 403 to anybody this lets through by mistake.
  const mayEnd = role === 'admin' || role === 'organiser'
  // Students are uploaded by whoever handles the sheets, which includes an
  // evaluator; and only while the contest is open, which the API enforces.
  const mayUpload =
    (role === 'admin' || role === 'organiser' || role === 'evaluator') && contest.status === 'open'
  const totals = studentTotals(tree)

  async function act(verb: LifecycleVerb) {
    try {
      await lifecycle.mutateAsync(verb)
      toast.success(`${contest.name} is now ${verb === 'reopen' ? 'open' : `${verb}d`}.`)
    } catch (error) {
      toast.error(errorMessage(error, 'That could not be done. Try again.'))
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="es-page es-contest" data-module={contest.module}>
      <header className="es-contestHead">
        <div className="es-contestHead__top">
          <span className="es-contestHead__icon" aria-hidden="true">
            <ModuleIcon module={contest.module} />
          </span>
          <div className="es-contestHead__title">
            <div className="es-contestHead__nameRow">
              <h1>{contest.name}</h1>
              <Pill tone={STATUS_TONE[contest.status] ?? 'neutral'} dot>
                {STATUS_LABEL[contest.status] ?? contest.status}
              </Pill>
            </div>
            <p className="es-contestHead__sub">
              {MODULE_LABEL[contest.module] ?? contest.module} · {contest.year} · added{' '}
              {WHEN.format(new Date(contest.created_at))}
            </p>
          </div>

          <div className="es-contestHead__actions">
            {/* The two uploads lead the row: a contest is a master and then
                its sheets. Before there are students, the empty card below
                offers the master upload instead. */}
            {mayUpload && totals.students > 0 && (
              <Button variant="secondary" onClick={() => setUploading(true)}>
                <UploadIcon /> Upload student master
              </Button>
            )}
            {mayUpload && totals.students > 0 && (
              <Link className="es-btn es-btn--primary" to={`/evaluations/${evaluationId}/entries`}>
                <UploadIcon /> Upload scanned sheets
              </Link>
            )}
            {mayEnd &&
              (contest.status === 'open' ? (
                <>
                  <Button variant="ghost" onClick={() => setPending('archive')}>
                    Archive
                  </Button>
                  <Button variant="secondary" onClick={() => setPending('finalise')}>
                    Finalise
                  </Button>
                </>
              ) : (
                <>
                  {contest.status === 'finalised' && (
                    <Button variant="ghost" onClick={() => setPending('archive')}>
                      Archive
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => setPending('reopen')}>
                    Reopen
                  </Button>
                </>
              ))}
            {role === 'admin' && <DeleteContest contest={contest} />}
          </div>
        </div>

        {/* DESIGN.md 3.6 opens the Overview on a row of figures, joined to
            the header. These are the ones that exist before any sheet is
            scanned. */}
        {totals.students > 0 && (
          <dl className="es-contestHead__stats" role="group" aria-label="Students in this contest">
            <Figure label="Students" value={totals.students} />
            <Figure label={totals.states === 1 ? 'State' : 'States'} value={totals.states} />
            <Figure label={totals.schools === 1 ? 'School' : 'Schools'} value={totals.schools} />
            <Figure label={totals.classes === 1 ? 'Class' : 'Classes'} value={totals.classes} />
          </dl>
        )}
      </header>

      {/* The path every contest walks (DESIGN.md principle 2). Steps not
          built yet are shown and not reachable. */}
      <StepStrip
        label="Steps of this contest"
        phases={EVALUATION_PHASES}
        steps={contestSteps('Overview')}
        onStepClick={(step) => {
          const path = contestStepPath(evaluationId, step)
          if (path) void navigate(path)
        }}
      />

      <OverviewPanels evaluationId={evaluationId} />

      <Card className="es-ovSchools">
        <h2 className="es-ovTitle">Students by school</h2>
        {totals.students > 0 && (
          <p className="es-ovLede">
            {plural(totals.students, 'student')} in {plural(totals.schools, 'school')} across{' '}
            {plural(totals.states, 'state')}
          </p>
        )}
        {folders.isPending ? (
          <p className="es-muted">Loading…</p>
        ) : folders.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(folders.error, 'The folders could not be loaded.')}
          </p>
        ) : tree.length === 0 ? (
          <div className="es-empty">
            <p>
              <strong>No students yet.</strong> Upload the school&apos;s master sheet and the
              states, schools, classes and sections are built from it.
            </p>
            {mayUpload && (
              <Button variant="primary" onClick={() => setUploading(true)}>
                Upload student master
              </Button>
            )}
          </div>
        ) : (
          <StudentsBySchool tree={tree} />
        )}
      </Card>

      <OverviewRecent evaluationId={evaluationId} />

      <UploadMaster
        evaluationId={evaluationId}
        open={uploading}
        onClose={() => setUploading(false)}
      />

      <ConfirmModal
        open={pending !== null}
        onCancel={() => setPending(null)}
        onConfirm={() => void act(pending ?? 'reopen')}
        loading={lifecycle.isPending}
        title={CONFIRM[pending ?? 'reopen'].title}
        message={CONFIRM[pending ?? 'reopen'].message}
        confirmLabel={CONFIRM[pending ?? 'reopen'].label}
      />
    </div>
  )
}

const COUNT = new Intl.NumberFormat('en-IN')

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="es-stat">
      <dt>{label}</dt>
      <dd>{COUNT.format(value)}</dd>
    </div>
  )
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${COUNT.format(n)} ${n === 1 ? one : many}`
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M8 10.5V2.5M4.5 6 8 2.5 11.5 6M2.5 11v2.5h11V11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
