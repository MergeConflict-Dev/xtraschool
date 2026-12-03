import type {
  ClassOut,
  EvaluationOut,
  PaperIn,
  PaperOut,
  RubricsOut,
} from '@extraschool/api-client'
import { Button, Card, ConfirmModal, Input, NumericInput, Pill, toast } from '@extraschool/ui'
import { useEffect, useId, useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'

import { errorMessage } from '../api/client'
import { useCurrentSession } from '../auth/session'
import { ContestPage } from '../evaluations/ContestPage'
import { useEvaluation } from '../evaluations/useEvaluations'
import { useRubricActions, useRubrics } from '../evaluations/useRubrics'

const N = new Intl.NumberFormat('en-IN')
const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
const NEW = 'new'

/**
 * PT-018. The contest's question papers and what each is marked on.
 *
 * A contest sets different papers to different classes -- crayons for LKG,
 * water colour for Classes VII-VIII -- so the page is a list of papers and
 * one paper open for editing. Each class sits one paper, which is what
 * decides the rubric a student's sheet is marked on.
 *
 * Edits are a draft until saved. Saving a paper whose current version has
 * marked sheets asks first: it makes a new version, and those sheets keep
 * their old marks until somebody re-marks them.
 *
 * A drawing contest calls them sections: the children draw rather than sit
 * a question paper, and "paper" reads as the sheet they draw on.
 */
export function EvaluationSetup() {
  const { evaluationId = '' } = useParams()
  const module = useEvaluation(evaluationId).data?.data.module
  const words = wordsFor(module)
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Setup"
      title="Setup"
      lede={
        module === 'drawing'
          ? 'The sections, and what each is marked on.'
          : 'The question papers, and what each is marked on.'
      }
      actions={<Coverage evaluationId={evaluationId} words={words} />}
    >
      {(contest) => <Body contest={contest} />}
    </ContestPage>
  )
}

interface Words {
  one: string
  One: string
  many: string
  Many: string
}

const SECTION: Words = { one: 'section', One: 'Section', many: 'sections', Many: 'Sections' }
const PAPER: Words = { one: 'paper', One: 'Paper', many: 'papers', Many: 'Papers' }

function wordsFor(module: string | undefined): Words {
  return module === 'drawing' ? SECTION : PAPER
}

/**
 * The two facts that say whether Setup is finished: how many papers there
 * are, and whether every class with students sits one.
 */
function Coverage({ evaluationId, words }: { evaluationId: string; words: Words }) {
  const data = useRubrics(evaluationId).data?.data
  if (!data) return null
  const withStudents = data.classes.filter((c) => c.students > 0)
  const base = withStudents.length > 0 ? withStudents : data.classes
  const left = base.filter((c) => c.paper_id === null).length
  const count = data.papers.length
  return (
    <div className="es-su__coverage">
      <Pill>
        {N.format(count)} {count === 1 ? words.one : words.many}
      </Pill>
      {base.length > 0 &&
        (left === 0 ? (
          <Pill tone="success">
            ✓ All {N.format(base.length)} classes have a {words.one}
          </Pill>
        ) : (
          <Pill tone="warning">
            {N.format(left)} of {N.format(base.length)} classes have no {words.one}
          </Pill>
        ))}
    </div>
  )
}

function Body({ contest }: { contest: EvaluationOut }) {
  const { role } = useCurrentSession()
  const mayEdit = (role === 'admin' || role === 'organiser') && contest.status === 'open'
  const words = wordsFor(contest.module)
  const rubrics = useRubrics(contest.id)
  const data = rubrics.data?.data
  const [params, setParams] = useSearchParams()
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<string | null>(null)

  const papers = data?.papers ?? []
  const wanted = params.get('paper')
  const selected =
    wanted === NEW && mayEdit ? NEW : (papers.find((p) => p.id === wanted)?.id ?? papers[0]?.id)

  const open = (id: string) => {
    setDirty(false)
    setLeaving(null)
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        next.set('paper', id)
        return next
      },
      { replace: true },
    )
  }
  const choose = (id: string) => {
    if (id === selected) return
    if (dirty) setLeaving(id)
    else open(id)
  }

  if (rubrics.isError) {
    return (
      <p className="es-notice" role="alert">
        {errorMessage(rubrics.error, `The ${words.many} could not be loaded.`)}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  if (papers.length === 0 && selected !== NEW) {
    return (
      <NoPapers
        contest={contest}
        data={data}
        mayEdit={mayEdit}
        words={words}
        onBlank={() => open(NEW)}
      />
    )
  }

  const current = papers.find((p) => p.id === selected)
  return (
    <>
      <Uncovered classes={data.classes} words={words} />
      <div className="es-su">
        <nav className="es-su__list" aria-label={words.Many}>
          <div className="es-su__listHead" aria-hidden="true">
            <span>{words.Many}</span>
            <span>Out of</span>
          </div>
          <ul>
            {papers.map((paper) => (
              <li key={paper.id}>
                <button
                  type="button"
                  className="es-su__item"
                  aria-current={paper.id === selected ? 'true' : undefined}
                  onClick={() => choose(paper.id)}
                >
                  <span className="es-su__itemText">
                    <span className="es-su__itemName">{paper.name}</span>
                    <span className="es-su__itemMeta">{classSpan(paper.class_labels)}</span>
                    {paper.stale > 0 && (
                      <Pill tone="warning">{N.format(paper.stale)} to re-mark</Pill>
                    )}
                  </span>
                  <span className="es-su__marks">{paper.total} marks</span>
                </button>
              </li>
            ))}
          </ul>
          {mayEdit && (
            <button
              type="button"
              className="es-su__add"
              aria-pressed={selected === NEW}
              onClick={() => choose(NEW)}
            >
              <span aria-hidden="true">+</span> Add a {words.one}
            </button>
          )}
        </nav>

        <PaperEditor
          // A different paper is a fresh draft.
          key={selected}
          evaluationId={contest.id}
          paper={current ?? null}
          classes={data.classes}
          papers={papers}
          mayEdit={mayEdit}
          words={words}
          onDirtyChange={setDirty}
          onSaved={open}
          onRemoved={() => open(papers.find((p) => p.id !== selected)?.id ?? '')}
          onCancelNew={() => open(papers[0]?.id ?? '')}
        />
      </div>

      <ConfirmModal
        open={leaving !== null}
        title="Leave without saving?"
        message={`Your changes to this ${words.one} have not been saved.`}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onCancel={() => setLeaving(null)}
        onConfirm={() => leaving && open(leaving)}
      />
    </>
  )
}

function NoPapers({
  contest,
  data,
  mayEdit,
  words,
  onBlank,
}: {
  contest: EvaluationOut
  data: RubricsOut
  mayEdit: boolean
  words: Words
  onBlank: () => void
}) {
  const { loadStandard } = useRubricActions(contest.id)
  return (
    <Card className="es-setup__empty">
      <h2>{words === SECTION ? 'No sections yet' : 'No question papers yet'}</h2>
      <p className="es-muted">
        Each {words.one} covers some classes and has its own criteria and marks. A student’s sheet
        is marked on the {words.one} their class is in.
      </p>
      {data.can_load_standard && (
        <p>
          The <strong>Doodles Derby criteria</strong> make seven {words.many}: LKG &amp; UKG,
          Classes I–III, IV, V, VI, VII–VIII (water colour) and IX–XII (acrylic). Load them and
          change anything that differs this year.
        </p>
      )}
      {mayEdit ? (
        <div className="es-setup__emptyActions">
          {data.can_load_standard && (
            <Button
              variant="primary"
              loading={loadStandard.isPending}
              onClick={() =>
                loadStandard.mutate(undefined, {
                  onSuccess: () => toast.success(`Seven ${words.many} loaded.`),
                  onError: (error) =>
                    toast.error(errorMessage(error, `The ${words.many} could not be loaded.`)),
                })
              }
            >
              Load the Doodles Derby criteria
            </Button>
          )}
          <Button variant={data.can_load_standard ? 'secondary' : 'primary'} onClick={onBlank}>
            Start a blank {words.one}
          </Button>
        </div>
      ) : (
        <p className="es-muted">An organiser sets these up.</p>
      )}
    </Card>
  )
}

/** Classes with students in the master that sit no paper cannot be marked. */
function Uncovered({ classes, words }: { classes: ClassOut[]; words: Words }) {
  const left = classes.filter((c) => c.paper_id === null && c.students > 0)
  if (left.length === 0) return null
  return (
    <p className="es-notice" role="status">
      {left.map((c, i) => (
        <span key={c.key}>
          {i > 0 && (i === left.length - 1 ? ' and ' : ', ')}
          <strong>{c.label}</strong> ({N.format(c.students)})
        </span>
      ))}{' '}
      {left.length === 1 ? 'is' : 'are'} in no {words.one} yet, so{' '}
      {left.length === 1 ? 'its' : 'their'} sheets cannot be marked. Add{' '}
      {left.length === 1 ? 'it' : 'them'} to a {words.one}.
    </p>
  )
}

/** "Classes I, II, III" rather than "Class I, Class II, Class III". */
function classSpan(labels: string[]): string {
  const numbered = labels.filter((l) => l.startsWith('Class '))
  const others = labels.filter((l) => !l.startsWith('Class '))
  const parts = [...others]
  if (numbered.length === 1) parts.push(numbered[0] ?? '')
  if (numbered.length > 1)
    parts.push(`Classes ${numbered.map((l) => l.slice('Class '.length)).join(', ')}`)
  return parts.join(', ')
}

function TrashIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function Chevron({ up }: { up: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// ------------------------------------------------------------------ editor

interface DraftCriterion {
  id: string
  name: string
  max: string
  guide: string
}

interface Draft {
  name: string
  classes: number[]
  criteria: DraftCriterion[]
}

let nextId = 0
const rowId = () => `c${String(++nextId)}`

function draftOf(paper: PaperOut | null): Draft {
  if (!paper) return { name: '', classes: [], criteria: [blankCriterion()] }
  return {
    name: paper.name,
    classes: [...paper.classes],
    criteria: paper.criteria.map((c) => ({
      id: rowId(),
      name: c.name,
      max: String(c.max),
      guide: c.guide,
    })),
  }
}

function blankCriterion(): DraftCriterion {
  return { id: rowId(), name: '', max: '2', guide: '' }
}

function toRequest(draft: Draft): PaperIn {
  return {
    name: draft.name.trim(),
    classes: [...draft.classes].sort((a, b) => a - b),
    criteria: draft.criteria.map((c) => ({
      name: c.name.trim(),
      max: Number(c.max),
      guide: c.guide.trim(),
    })),
  }
}

function problemWith(draft: Draft, words: Words): string | null {
  if (!draft.name.trim()) return `Give the ${words.one} a name.`
  if (draft.classes.length === 0) return `Choose the classes in this ${words.one}.`
  if (draft.criteria.length === 0) return 'Add at least one criterion.'
  for (const [i, c] of draft.criteria.entries()) {
    if (!c.name.trim()) return `Criterion ${String(i + 1)} needs a name.`
    const max = Number(c.max)
    if (!Number.isInteger(max) || max < 1 || max > 100)
      return `“${c.name.trim()}” needs whole marks from 1 to 100.`
  }
  return null
}

function PaperEditor({
  evaluationId,
  paper,
  classes,
  papers,
  mayEdit,
  words,
  onDirtyChange,
  onSaved,
  onRemoved,
  onCancelNew,
}: {
  evaluationId: string
  paper: PaperOut | null
  classes: ClassOut[]
  papers: PaperOut[]
  mayEdit: boolean
  words: Words
  onDirtyChange: (dirty: boolean) => void
  onSaved: (id: string) => void
  onRemoved: () => void
  onCancelNew: () => void
}) {
  const { create, update, remove } = useRubricActions(evaluationId)
  const [original, setOriginal] = useState(() => draftOf(paper))
  const [draft, setDraft] = useState(original)
  const [confirming, setConfirming] = useState<'save' | 'remove' | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [classesOpen, setClassesOpen] = useState(true)
  // Rows whose "what to look for" was opened by hand this time: the field
  // shows by itself only once it has something in it.
  const [guideOpen, setGuideOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [justOpened, setJustOpened] = useState<string | null>(null)
  const headingId = useId()
  const classesLabelId = useId()
  const classesGridId = useId()

  const request = toRequest(draft)
  const dirty = useMemo(
    () => JSON.stringify(request) !== JSON.stringify(toRequest(original)),
    [request, original],
  )
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const problem = problemWith(draft, words)
  const total = draft.criteria.reduce((sum, c) => sum + (Number(c.max) || 0), 0)
  const marksChanged =
    paper !== null &&
    JSON.stringify(request.criteria) !==
      JSON.stringify(paper.criteria.map((c) => ({ name: c.name, max: c.max, guide: c.guide })))
  const owner = new Map(papers.map((p) => [p.id, p.name]))
  const saving = create.isPending || update.isPending
  const removable = paper !== null && paper.scored === 0 && paper.stale === 0
  const chosen = classes.filter((c) => draft.classes.includes(c.key)).map((c) => c.label)

  const set = (patch: Partial<Draft>) => {
    setServerError(null)
    setDraft((previous) => ({ ...previous, ...patch }))
  }
  const setCriterion = (id: string, patch: Partial<DraftCriterion>) =>
    set({ criteria: draft.criteria.map((c) => (c.id === id ? { ...c, ...patch } : c)) })

  const save = () => {
    setConfirming(null)
    const fail = (error: unknown) =>
      setServerError(errorMessage(error, `The ${words.one} could not be saved.`))
    if (paper === null) {
      create.mutate(request, {
        onSuccess: (saved) => {
          toast.success(`“${saved.data.name}” added.`)
          onDirtyChange(false)
          onSaved(saved.data.id)
        },
        onError: fail,
      })
      return
    }
    update.mutate(
      { rubricId: paper.id, paper: request },
      {
        onSuccess: (saved) => {
          const next = draftOf(saved.data.paper)
          setOriginal(next)
          setDraft(next)
          toast.success(
            saved.data.new_version
              ? `Saved as version ${String(saved.data.paper.version)}.`
              : `${words.One} saved.`,
          )
        },
        onError: fail,
      },
    )
  }

  return (
    <section className="es-card es-su__editor" aria-labelledby={headingId}>
      <h2 id={headingId} className="es-sr-only">
        {paper ? paper.name : `New ${words.one}`}
      </h2>

      <div className="es-su__nameRow">
        <Input
          label={`${words.One} name`}
          fieldClassName="es-su__name"
          value={draft.name}
          onChange={(event) => set({ name: event.target.value })}
          placeholder={
            words === SECTION ? 'e.g. Classes VII–VIII · Water colour' : 'e.g. Classes I–III'
          }
          disabled={!mayEdit}
          maxLength={80}
          hint={
            paper ? (
              <>
                Version {paper.version} · saved {DATE.format(new Date(paper.saved_at))} ·{' '}
                {N.format(paper.students)} {paper.students === 1 ? 'student' : 'students'}
                {paper.scored > 0 && <> · {N.format(paper.scored)} marked on this version</>}
              </>
            ) : undefined
          }
        />
        <span className="es-su__outOf" aria-label={`Out of ${String(total)}`}>
          <span className="es-su__outOfLabel" aria-hidden="true">
            Out of
          </span>
          <span className="es-su__outOfValue" aria-hidden="true">
            {total}
          </span>
        </span>
        {mayEdit && removable && (
          <button
            type="button"
            className="es-su__trash"
            aria-label={`Remove ${words.one}`}
            title={`Remove ${words.one}`}
            onClick={() => setConfirming('remove')}
          >
            <TrashIcon />
          </button>
        )}
      </div>

      {paper && paper.stale > 0 && (
        <p className="es-notice">
          {N.format(paper.stale)} {paper.stale === 1 ? 'sheet was' : 'sheets were'} marked on an
          earlier version of this {words.one}. They keep those marks until they are marked again on
          version {paper.version}.
        </p>
      )}

      <div className="es-su__classes">
        <span className="es-su__label" id={classesLabelId}>
          Classes in this {words.one}
        </span>
        <div className="es-su__classBox">
          <button
            type="button"
            className="es-su__classToggle"
            aria-expanded={classesOpen}
            aria-controls={classesGridId}
            onClick={() => setClassesOpen((was) => !was)}
          >
            <span className={chosen.length === 0 ? 'es-muted' : undefined}>
              {chosen.length > 0 ? chosen.join(', ') : 'No classes chosen yet'}
            </span>
            <Chevron up={classesOpen} />
          </button>
          {classesOpen && (
            <fieldset
              id={classesGridId}
              className="es-su__classGrid"
              aria-labelledby={classesLabelId}
              disabled={!mayEdit}
            >
              {classes.map((c) => {
                const elsewhere = c.paper_id !== null && c.paper_id !== paper?.id
                const on = draft.classes.includes(c.key)
                return (
                  <label
                    key={c.key}
                    className="es-su__class"
                    data-taken={elsewhere || undefined}
                    title={
                      elsewhere ? `In ${owner.get(c.paper_id ?? '') ?? `another ${words.one}`}` : ''
                    }
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={elsewhere || !mayEdit}
                      onChange={() =>
                        set({
                          classes: on
                            ? draft.classes.filter((k) => k !== c.key)
                            : [...draft.classes, c.key],
                        })
                      }
                    />
                    <span>{c.label}</span>
                    {c.students > 0 && (
                      <span className="es-su__classCount">{N.format(c.students)}</span>
                    )}
                  </label>
                )
              })}
            </fieldset>
          )}
        </div>
        <p className="es-hint">
          A class is in one {words.one}. Greyed-out classes are in another one.
        </p>
      </div>

      <table className="es-su__criteria">
        <caption className="es-sr-only">Criteria and marks</caption>
        <thead>
          <tr>
            <th scope="col">No.</th>
            <th scope="col">What it is marked on</th>
            <th scope="col" className="es-num">
              Marks
            </th>
            {mayEdit && (
              <th scope="col">
                <span className="es-sr-only">Remove</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {draft.criteria.map((c, i) => {
            const showGuide = c.guide !== '' || guideOpen.has(c.id)
            return (
              <tr key={c.id}>
                <td className="es-su__no">{i + 1}</td>
                <td>
                  <Input
                    label={`Criterion ${String(i + 1)}`}
                    labelHidden
                    value={c.name}
                    onChange={(event) => setCriterion(c.id, { name: event.target.value })}
                    placeholder="e.g. Colouring without leaving gaps"
                    disabled={!mayEdit}
                  />
                  {showGuide ? (
                    <Input
                      label={`What to look for, criterion ${String(i + 1)}`}
                      labelHidden
                      fieldClassName="es-su__guide"
                      value={c.guide}
                      onChange={(event) => setCriterion(c.id, { guide: event.target.value })}
                      placeholder="What to look for (optional, given to the AI)"
                      disabled={!mayEdit}
                      maxLength={500}
                      autoFocus={justOpened === c.id}
                    />
                  ) : (
                    mayEdit && (
                      <button
                        type="button"
                        className="es-su__guideLink"
                        aria-label={`Add what to look for, criterion ${String(i + 1)}`}
                        onClick={() => {
                          setGuideOpen((was) => new Set(was).add(c.id))
                          setJustOpened(c.id)
                        }}
                      >
                        + What to look for
                      </button>
                    )
                  )}
                </td>
                <td className="es-num">
                  <NumericInput
                    label={`Marks for criterion ${String(i + 1)}`}
                    labelHidden
                    compact
                    value={c.max}
                    min={1}
                    max={100}
                    onValueChange={(max) => setCriterion(c.id, { max })}
                    disabled={!mayEdit}
                  />
                </td>
                {mayEdit && (
                  <td>
                    <button
                      type="button"
                      className="es-su__x"
                      aria-label={`Remove criterion ${String(i + 1)}`}
                      disabled={draft.criteria.length === 1}
                      onClick={() => set({ criteria: draft.criteria.filter((x) => x.id !== c.id) })}
                    >
                      ×
                    </button>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td />
            <td>
              {mayEdit && (
                <button
                  type="button"
                  className="es-su__addCriterion"
                  disabled={draft.criteria.length >= 12}
                  onClick={() => set({ criteria: [...draft.criteria, blankCriterion()] })}
                >
                  <span aria-hidden="true">+</span> Add criterion
                </button>
              )}
            </td>
            <td className="es-num es-su__total">
              <span className="es-su__totalLabel">Total</span>
              <span className="es-su__totalValue">{total}</span>
            </td>
            {mayEdit && <td />}
          </tr>
        </tfoot>
      </table>

      {mayEdit && (
        <>
          {(serverError ?? (dirty && problem)) && (
            <p className="es-field__error" role="alert">
              {serverError ?? problem}
            </p>
          )}

          <footer className="es-su__foot">
            <span className="es-su__status" aria-live="polite">
              {paper === null
                ? `A new ${words.one}`
                : dirty
                  ? 'Unsaved changes'
                  : 'No changes to save'}
            </span>
            <Button
              variant="secondary"
              disabled={paper !== null && !dirty}
              onClick={() => {
                if (paper === null) {
                  onDirtyChange(false)
                  onCancelNew()
                  return
                }
                setDraft(original)
                setServerError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!dirty || problem !== null}
              onClick={() =>
                marksChanged && paper && paper.scored > 0 ? setConfirming('save') : save()
              }
            >
              {paper ? `Save ${words.one}` : `Add ${words.one}`}
            </Button>
          </footer>
        </>
      )}

      {paper && (
        <>
          <ConfirmModal
            open={confirming === 'save'}
            title={`Save as version ${String(paper.version + 1)}?`}
            message={
              <>
                {N.format(paper.scored)} {paper.scored === 1 ? 'sheet has' : 'sheets have'} been
                marked on version {paper.version}. Saving makes version {paper.version + 1}; those
                sheets keep their marks until they are marked again on the new version.
              </>
            }
            confirmLabel={`Save version ${String(paper.version + 1)}`}
            loading={saving}
            onCancel={() => setConfirming(null)}
            onConfirm={save}
          />
          <ConfirmModal
            open={confirming === 'remove'}
            title={`Remove “${paper.name}”?`}
            message={`${paper.class_labels.join(', ')} will be in no ${words.one} until they are added to another.`}
            confirmLabel={`Remove ${words.one}`}
            destructive
            loading={remove.isPending}
            onCancel={() => setConfirming(null)}
            onConfirm={() =>
              remove.mutate(paper.id, {
                onSuccess: () => {
                  setConfirming(null)
                  toast.success(`“${paper.name}” removed.`)
                  onDirtyChange(false)
                  onRemoved()
                },
                onError: (error) => {
                  setConfirming(null)
                  toast.error(errorMessage(error, `The ${words.one} could not be removed.`))
                },
              })
            }
          />
        </>
      )}
    </section>
  )
}
