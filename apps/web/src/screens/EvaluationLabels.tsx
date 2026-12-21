import type { FacetOut } from '@extraschool/api-client'
import {
  Card,
  EVALUATION_PHASES,
  SearchSelect,
  type SearchSelectOption,
  Select,
  StepStrip,
} from '@extraschool/ui'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { errorCode, errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { contestStepPath, contestSteps } from '../evaluations/contestSteps'
import { LabelCodes } from '../evaluations/LabelCodes'
import {
  LABELS_KEY,
  labelPdfUrl,
  useEvaluation,
  useLabelRuns,
  useLabelSummary,
  type LabelChoice,
} from '../evaluations/useEvaluations'

const N = new Intl.NumberFormat('en-IN')
const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

/**
 * PT-010. QR labels for the students of one contest.
 *
 * Labels go out with a bundle -- a state's, a school's, one coordinator's
 * -- or one class's, so the page is a selection and a download, not a print
 * of everything. The choices narrow each other downwards (a state offers its
 * schools, and the class list counts only what is chosen above it) and never
 * upwards, so changing one's mind does not mean clearing everything first.
 *
 * The choice lives in the URL, so the link to "Ravi's labels" can be sent
 * to whoever is at the printer.
 */
export function EvaluationLabels() {
  const { evaluationId = '' } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { role } = useCurrentSession()
  const [params, setParams] = useSearchParams()
  const [guides, setGuides] = useState(false)

  const choice: LabelChoice = {
    state: params.get('state') ?? '',
    school: params.get('school') ?? '',
    coordinator: params.get('coordinator') ?? '',
    klass: params.get('class') ?? '',
    copies: Math.min(4, Math.max(1, Number(params.get('copies') ?? 1) || 1)),
  }

  const evaluation = useEvaluation(evaluationId)
  const summary = useLabelSummary(evaluationId, choice)
  const runs = useLabelRuns(evaluationId)
  const mayPrint = role === 'admin' || role === 'organiser' || role === 'evaluator'

  /** A choice, and every choice below it cleared: a school belongs to a state. */
  function choose(key: 'state' | 'school' | 'coordinator' | 'class' | 'copies', value: string) {
    const next = new URLSearchParams(params)
    const below = { state: ['school', 'coordinator'], school: ['coordinator'] } as const
    if (value) next.set(key, value)
    else next.delete(key)
    if (key === 'state' || key === 'school') for (const cleared of below[key]) next.delete(cleared)
    setParams(next, { replace: true })
  }

  const contest = evaluation.data?.data
  const data = summary.data?.data
  const tooMany = data ? data.labels > data.max_labels : false
  const canDownload = mayPrint && data !== undefined && data.students > 0 && !tooMany

  function afterDownload() {
    // The browser downloads on its own; the log row exists once the PDF
    // has been made, which takes a few seconds for a big selection.
    for (const delay of [2000, 8000]) {
      setTimeout(
        () => void queryClient.invalidateQueries({ queryKey: [...LABELS_KEY, 'runs'] }),
        delay,
      )
    }
  }

  if (evaluation.isError) {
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

  return (
    <div className="es-page es-contest" data-module={contest?.module}>
      <header className="es-hero es-hero--plain">
        <div className="es-hero__top">
          <div>
            <h1>QR codes</h1>
            <p className="es-hero__lede">
              {contest ? (
                <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
                  {contest.name}
                </Link>
              ) : (
                ' '
              )}{' '}
              · Stick one on the front sheet of each student&apos;s work.
            </p>
          </div>
        </div>
      </header>

      <StepStrip
        label="Steps of this contest"
        phases={EVALUATION_PHASES}
        steps={contestSteps('QR codes')}
        onStepClick={(step) => {
          const path = contestStepPath(evaluationId, step)
          if (path) void navigate(path)
        }}
      />

      <Card className="es-print">
        <h2 className="es-panelHeading">Print labels</h2>
        {summary.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(summary.error, 'The students could not be counted.')}
          </p>
        ) : data && data.states.length === 0 ? (
          <p className="es-muted">
            This contest has no students yet.{' '}
            <Link className="es-linkBtn" to={`/evaluations/${evaluationId}`}>
              Upload the student master
            </Link>{' '}
            first.
          </p>
        ) : (
          <>
            <div className="es-print__choices">
              <Select
                label="Labels per student"
                value={String(choice.copies)}
                onChange={(event) =>
                  choose('copies', event.target.value === '1' ? '' : event.target.value)
                }
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </div>

            <div className="es-print__result" aria-live="polite" aria-busy={summary.isFetching}>
              <span className="es-print__sheet" aria-hidden="true">
                {Array.from({ length: 24 }, (_, index) => (
                  <span key={index} />
                ))}
              </span>
              <div className="es-print__what">
                {data && (
                  <>
                    <p className="es-print__sheets">
                      {N.format(data.pages)} {data.pages === 1 ? 'sheet' : 'sheets'} of A4
                    </p>
                    <p className="es-print__detail">
                      {N.format(data.labels)} {data.labels === 1 ? 'label' : 'labels'} for{' '}
                      {N.format(data.students)} {data.students === 1 ? 'student' : 'students'}, 24
                      labels a sheet. Narrow the list below to print a state, school, coordinator or
                      class.
                    </p>
                  </>
                )}
                <label className="es-check">
                  <input
                    type="checkbox"
                    checked={guides}
                    onChange={(event) => setGuides(event.target.checked)}
                  />
                  Outline each label, for a test print on plain paper
                </label>
              </div>
              {canDownload ? (
                <a
                  className="es-btn es-btn--primary es-btn--lg es-print__download"
                  href={labelPdfUrl(evaluationId, choice, guides)}
                  download
                  onClick={afterDownload}
                >
                  <DownloadIcon />
                  Download PDF
                </a>
              ) : (
                <span
                  className="es-btn es-btn--primary es-btn--lg es-print__download"
                  aria-disabled="true"
                >
                  <DownloadIcon />
                  Download PDF
                </span>
              )}
            </div>
            {tooMany && data && (
              <p className="es-notice" role="alert">
                One file holds at most {N.format(data.max_labels)} labels. Choose a state, school or
                coordinator in the list below to print in parts.
              </p>
            )}
            {!mayPrint && (
              <p className="es-muted es-print__role">
                Printing labels needs the evaluator role or above.
              </p>
            )}
          </>
        )}
      </Card>

      {data && data.states.length > 0 && (
        <LabelCodes
          evaluationId={evaluationId}
          choice={choice}
          mayPrint={mayPrint}
          filters={
            <>
              <SearchSelect
                labelHidden
                fieldClassName="es-choose"
                label="State"
                value={choice.state}
                onChange={(value) => choose('state', value)}
                searchPlaceholder="Search states"
                options={[
                  { value: '', label: 'All states' },
                  ...options(data?.states, choice.state),
                ]}
              />
              <SearchSelect
                labelHidden
                fieldClassName="es-choose"
                label="School"
                value={choice.school}
                onChange={(value) => choose('school', value)}
                searchPlaceholder="Search schools"
                options={[
                  {
                    value: '',
                    label: choice.state ? `All schools in ${choice.state}` : 'All schools',
                  },
                  ...options(data?.schools, choice.school, !choice.state),
                ]}
              />
              <SearchSelect
                labelHidden
                fieldClassName="es-choose"
                label="Coordinator"
                value={choice.coordinator}
                onChange={(value) => choose('coordinator', value)}
                searchPlaceholder="Search coordinators"
                options={[
                  { value: '', label: 'All coordinators' },
                  ...options(data?.coordinators, choice.coordinator),
                ]}
              />
              <SearchSelect
                labelHidden
                fieldClassName="es-choose"
                label="Class"
                value={choice.klass}
                onChange={(value) => choose('class', value)}
                searchPlaceholder="Search classes"
                options={[
                  { value: '', label: 'All classes' },
                  ...(data?.classes ?? []).map((c) => ({
                    value: String(c.key),
                    label: `${c.name} — ${N.format(c.students)}`,
                  })),
                ]}
              />
            </>
          }
        />
      )}

      <Card>
        <h2 className="es-panelHeading">Printed so far</h2>
        {runs.isPending ? (
          <p className="es-muted">Loading…</p>
        ) : runs.isError ? (
          <p className="es-notice" role="alert">
            {errorMessage(runs.error, 'What has been printed could not be loaded.')}
          </p>
        ) : (runs.data?.data.length ?? 0) === 0 ? (
          <p className="es-muted">Nothing printed yet. Each download is listed here.</p>
        ) : (
          <table className="es-runs">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">By</th>
                <th scope="col">Selection</th>
                <th scope="col" className="es-runs__n">
                  Students
                </th>
                <th scope="col" className="es-runs__n">
                  Sheets
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.data?.data.map((run) => (
                <tr key={run.id}>
                  <td>{WHEN.format(new Date(run.created_at))}</td>
                  <td>{run.printed_by ?? '—'}</td>
                  <td>
                    {Object.values(run.filters).join(' · ') || 'Everyone'}
                    {run.copies > 1 && <span className="es-muted"> · {run.copies} each</span>}
                  </td>
                  <td className="es-runs__n">{N.format(run.students)}</td>
                  <td className="es-runs__n">{N.format(run.pages)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  )
}

function DownloadIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * The choices, each with its count. A school is shown with its state when
 * no state is chosen, because two states can each have a Kendriya Vidyalaya.
 * The current value is kept even when it is not in the list, so a narrowed
 * list cannot silently change what the select shows.
 */
function options(
  facets: readonly FacetOut[] | undefined,
  current: string,
  withState = false,
): SearchSelectOption[] {
  const list = facets ?? []
  const present = list.some((facet) => facet.name === current)
  return [
    ...(current && !present ? [{ value: current, label: current }] : []),
    ...list.map((facet) => ({
      value: facet.name,
      label: `${facet.name}${withState && facet.state ? ` (${facet.state})` : ''} — ${N.format(
        facet.students,
      )}`,
    })),
  ]
}
