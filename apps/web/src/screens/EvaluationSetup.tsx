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
 */
export function EvaluationSetup() {
  const { evaluationId = '' } = useParams()
  return (
    <ContestPage
      evaluationId={evaluationId}
      step="Setup"
      title="Setup"
      lede="The question papers, and what each is marked on."
    >
      {(contest) => <Body contest={contest} />}
    </ContestPage>
  )
}

function Body({ contest }: { contest: EvaluationOut }) {
  const { role } = useCurrentSession()
  const mayEdit = (role === 'admin' || role === 'organiser') && contest.status === 'open'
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
        {errorMessage(rubrics.error, 'The papers could not be loaded.')}
      </p>
    )
  }
  if (!data) return <p className="es-muted">Loading…</p>

  if (papers.length === 0 && selected !== NEW) {
    return <NoPapers contest={contest} data={data} mayEdit={mayEdit} onBlank={() => open(NEW)} />
  }

  const current = papers.find((p) => p.id === selected)
  return (
    <>
      <Uncovered classes={data.classes} />
      <div className="es-setup">
        <nav className="es-setup__papers" aria-label="Question papers">
          <ul>
            {papers.map((paper) => (
              <li key={paper.id}>
                <button
                  type="button"
                  className="es-setup__paper"
                  aria-current={paper.id === selected ? 'true' : undefined}
                  onClick={() => choose(paper.id)}
                >
                  <span className="es-setup__paperName">{paper.name}</span>
                  <span className="es-setup__paperMeta">
                    {classSpan(paper.class_labels)} · out of {paper.total}
                  </span>
                  {paper.stale > 0 && (
                    <Pill tone="warning">{N.format(paper.stale)} to re-mark</Pill>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {mayEdit && (
            <Button
              variant={selected === NEW ? 'secondary' : 'ghost'}
              className="es-setup__add"
              onClick={() => choose(NEW)}
            >
              + Add a paper
            </Button>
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
          onDirtyChange={setDirty}
          onSaved={open}
          onRemoved={() => open(papers.find((p) => p.id !== selected)?.id ?? '')}
          onCancelNew={() => open(papers[0]?.id ?? '')}
        />
      </div>

      <ConfirmModal
        open={leaving !== null}
        title="Leave without saving?"
        message="Your changes to this paper have not been saved."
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
  onBlank,
}: {
  contest: EvaluationOut
  data: RubricsOut
  mayEdit: boolean
  onBlank: () => void
}) {
  const { loadStandard } = useRubricActions(contest.id)
  return (
    <Card className="es-setup__empty">
      <h2>No question papers yet</h2>
      <p className="es-muted">
        Each paper covers some classes and has its own criteria and marks. A student’s sheet is
        marked on the paper their class sits.
      </p>
      {data.can_load_standard && (
        <p>
          The <strong>Doodles Derby criteria</strong> make seven papers: LKG &amp; UKG, Classes
          I–III, IV, V, VI, VII–VIII (water colour) and IX–XII (acrylic). Load them and change
          anything that differs this year.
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
                  onSuccess: () => toast.success('Seven papers loaded.'),
                  onError: (error) =>
                    toast.error(errorMessage(error, 'The papers could not be loaded.')),
                })
              }
            >
              Load the Doodles Derby criteria
            </Button>
          )}
          <Button variant={data.can_load_standard ? 'secondary' : 'primary'} onClick={onBlank}>
            Start a blank paper
          </Button>
        </div>
      ) : (
        <p className="es-muted">An organiser sets these up.</p>
      )}
    </Card>
  )
}

/** Classes with students in the master that sit no paper cannot be marked. */
function Uncovered({ classes }: { classes: ClassOut[] }) {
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
      {left.length === 1 ? 'sits' : 'sit'} no paper yet, so {left.length === 1 ? 'its' : 'their'}{' '}
      sheets cannot be marked. Add {left.length === 1 ? 'it' : 'them'} to a paper.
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

function problemWith(draft: Draft): string | null {
  if (!draft.name.trim()) return 'Give the paper a name.'
  if (draft.classes.length === 0) return 'Choose the classes that sit this paper.'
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
  const headingId = useId()

  const request = toRequest(draft)
  const dirty = useMemo(
    () => JSON.stringify(request) !== JSON.stringify(toRequest(original)),
    [request, original],
  )
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const problem = problemWith(draft)
  const total = draft.criteria.reduce((sum, c) => sum + (Number(c.max) || 0), 0)
  const marksChanged =
    paper !== null &&
    JSON.stringify(request.criteria) !==
      JSON.stringify(paper.criteria.map((c) => ({ name: c.name, max: c.max, guide: c.guide })))
  const owner = new Map(papers.map((p) => [p.id, p.name]))
  const saving = create.isPending || update.isPending

  const set = (patch: Partial<Draft>) => {
    setServerError(null)
    setDraft((previous) => ({ ...previous, ...patch }))
  }
  const setCriterion = (id: string, patch: Partial<DraftCriterion>) =>
    set({ criteria: draft.criteria.map((c) => (c.id === id ? { ...c, ...patch } : c)) })

  const save = () => {
    setConfirming(null)
    const fail = (error: unknown) =>
      setServerError(errorMessage(error, 'The paper could not be saved.'))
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
              : 'Paper saved.',
          )
        },
        onError: fail,
      },
    )
  }

  return (
    <section className="es-card es-paper" aria-labelledby={headingId}>
      <header className="es-paper__head">
        <div>
          <h2 id={headingId}>{paper ? paper.name : 'New paper'}</h2>
          {paper && (
            <p className="es-muted">
              Version {paper.version} · saved {DATE.format(new Date(paper.saved_at))} ·{' '}
              {N.format(paper.students)} {paper.students === 1 ? 'student' : 'students'}
              {paper.scored > 0 && <> · {N.format(paper.scored)} marked on this version</>}
            </p>
          )}
        </div>
        <span className="es-paper__total" aria-label={`Out of ${String(total)}`}>
          <span className="es-muted">Out of</span> {total}
        </span>
      </header>

      {paper && paper.stale > 0 && (
        <p className="es-notice">
          {N.format(paper.stale)} {paper.stale === 1 ? 'sheet was' : 'sheets were'} marked on an
          earlier version of this paper. They keep those marks until they are marked again on
          version {paper.version}.
        </p>
      )}

      <Input
        label="Paper name"
        value={draft.name}
        onChange={(event) => set({ name: event.target.value })}
        placeholder="e.g. Classes VII–VIII · Water colour"
        disabled={!mayEdit}
        maxLength={80}
      />

      <fieldset className="es-paper__classes" disabled={!mayEdit}>
        <legend>Classes that sit it</legend>
        <div className="es-chips">
          {classes.map((c) => {
            const elsewhere = c.paper_id !== null && c.paper_id !== paper?.id
            const on = draft.classes.includes(c.key)
            return (
              <button
                key={c.key}
                type="button"
                className="es-chip"
                aria-pressed={on}
                disabled={elsewhere || !mayEdit}
                title={elsewhere ? `Sits ${owner.get(c.paper_id ?? '') ?? 'another paper'}` : ''}
                onClick={() =>
                  set({
                    classes: on
                      ? draft.classes.filter((k) => k !== c.key)
                      : [...draft.classes, c.key],
                  })
                }
              >
                {c.label}
                {c.students > 0 && <span className="es-chip__count">{N.format(c.students)}</span>}
              </button>
            )
          })}
        </div>
        <p className="es-hint">A class sits one paper. Greyed-out classes are on another one.</p>
      </fieldset>

      <table className="es-runs es-criteria">
        <caption className="es-sr-only">Criteria and marks</caption>
        <thead>
          <tr>
            <th scope="col">No.</th>
            <th scope="col">Criterion</th>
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
          {draft.criteria.map((c, i) => (
            <tr key={c.id}>
              <td className="es-muted es-num">{i + 1}</td>
              <td>
                <Input
                  label={`Criterion ${String(i + 1)}`}
                  labelHidden
                  value={c.name}
                  onChange={(event) => setCriterion(c.id, { name: event.target.value })}
                  placeholder="e.g. Colouring without leaving gaps"
                  disabled={!mayEdit}
                />
                <Input
                  label={`What to look for, criterion ${String(i + 1)}`}
                  labelHidden
                  fieldClassName="es-criteria__guide"
                  value={c.guide}
                  onChange={(event) => setCriterion(c.id, { guide: event.target.value })}
                  placeholder="What to look for (optional, given to the AI)"
                  disabled={!mayEdit}
                  maxLength={500}
                />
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
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove criterion ${String(i + 1)}`}
                    disabled={draft.criteria.length === 1}
                    onClick={() => set({ criteria: draft.criteria.filter((x) => x.id !== c.id) })}
                  >
                    ×
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td />
            <th scope="row">Total</th>
            <td className="es-num es-criteria__total">{total}</td>
            {mayEdit && <td />}
          </tr>
        </tfoot>
      </table>

      {mayEdit && (
        <>
          <Button
            variant="ghost"
            className="es-criteria__add"
            disabled={draft.criteria.length >= 12}
            onClick={() => set({ criteria: [...draft.criteria, blankCriterion()] })}
          >
            + Add criterion
          </Button>

          {(serverError ?? (dirty && problem)) && (
            <p className="es-field__error" role="alert">
              {serverError ?? problem}
            </p>
          )}

          <footer className="es-paper__foot">
            {paper && paper.scored === 0 && paper.stale === 0 && (
              <Button variant="ghost" className="es-danger" onClick={() => setConfirming('remove')}>
                Remove paper
              </Button>
            )}
            <span className="es-spacer" />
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
              {paper ? 'Save paper' : 'Add paper'}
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
            message={`${paper.class_labels.join(', ')} will sit no paper until they are added to another.`}
            confirmLabel="Remove paper"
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
                  toast.error(errorMessage(error, 'The paper could not be removed.'))
                },
              })
            }
          />
        </>
      )}
    </section>
  )
}
