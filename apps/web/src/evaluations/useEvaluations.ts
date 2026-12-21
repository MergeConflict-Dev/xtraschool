import type { EvaluationIn, EvaluationOut } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { EVALUATION_PAGE_SIZE, type EvaluationFilters } from './evaluationFilters'
import { ENTRIES_KEY } from './useBatches'
import { RECONCILE_KEY } from './useReconcile'

export const EVALUATIONS_KEY = ['evaluations'] as const

export function evaluationsQueryKey(filters: EvaluationFilters) {
  return [...EVALUATIONS_KEY, filters] as const
}

export function useEvaluations(filters: EvaluationFilters) {
  return useQuery({
    queryKey: evaluationsQueryKey(filters),
    queryFn: () =>
      api.evaluation.listEvaluations({
        page: filters.page,
        pageSize: EVALUATION_PAGE_SIZE,
        sort: filters.sort,
        includeTotal: true,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.year !== null ? { year: filters.year } : {}),
        ...(filters.module ? { module: filters.module } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      }),
    placeholderData: (previous) => previous,
  })
}

/**
 * Pinned, then recently opened.
 *
 * Its own key rather than a child of EVALUATIONS_KEY: it answers a
 * different question and a filter change must not refetch it. Pinning does
 * invalidate it, which is the one write that changes what it says.
 */
export const SHORTLIST_KEY = ['evaluation-shortlist'] as const

export function useShortlist() {
  return useQuery({
    queryKey: SHORTLIST_KEY,
    queryFn: () => api.evaluation.shortlist(),
    staleTime: 30_000,
  })
}

export function useSetPinned() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ evaluation, pinned }: { evaluation: EvaluationOut; pinned: boolean }) =>
      pinned
        ? api.evaluation.pin({ evaluationId: evaluation.id })
        : api.evaluation.unpin({ evaluationId: evaluation.id }),
    // Both lists carry the pin, so both are stale after one click.
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
    },
  })
}

/** One contest. Fetching it is also what makes it "recent" for this reader. */
export function useEvaluation(evaluationId: string) {
  return useQuery({
    queryKey: [...EVALUATIONS_KEY, 'one', evaluationId] as const,
    queryFn: () => api.evaluation.getEvaluation({ evaluationId }),
  })
}

export const FOLDERS_KEY = ['evaluation-folders'] as const

export function useFolderTree(evaluationId: string) {
  return useQuery({
    queryKey: [...FOLDERS_KEY, evaluationId] as const,
    queryFn: () => api.evaluation.getTree({ evaluationId }),
  })
}

export type LifecycleVerb = 'finalise' | 'archive' | 'reopen'

/**
 * Finalise, archive, reopen.
 *
 * One hook for the three because they share everything but the endpoint:
 * each changes the status, each changes what the list and the shortlist
 * say, and each answers with the contest as it now stands.
 */
export function useLifecycle(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (verb: LifecycleVerb) => api.evaluation[verb]({ evaluationId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
    },
  })
}

/**
 * The student master (PT-006), previewed or applied.
 *
 * Applying it grows the folder tree and changes every count on it, so the
 * tree is refetched. A dry run changed nothing and refetches nothing --
 * refetching anyway would make the preview look like it had applied.
 */
export function useUploadMaster(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ file, sheet, dryRun }: { file: File; sheet: string | null; dryRun: boolean }) =>
      api.evaluation.uploadMaster({
        evaluationId,
        // Generated as `string` because the codegen renders `format: binary`
        // that way; its request builder appends a File untouched. Same cast,
        // same reason, as useImportWords.
        formData: { file: file as unknown as string },
        dryRun,
        ...(sheet ? { sheet } : {}),
      }),
    onSuccess: async (_result, variables) => {
      if (!variables.dryRun) {
        await queryClient.invalidateQueries({ queryKey: [...FOLDERS_KEY, evaluationId] })
        await queryClient.invalidateQueries({ queryKey: [...RECONCILE_KEY, evaluationId] })
        await queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
      }
    },
  })
}

/** A new contest. The list and the shortlist both change. */
export function useCreateEvaluation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: EvaluationIn) => api.evaluation.createEvaluation({ requestBody: body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
    },
  })
}

/**
 * Delete a contest and everything in it. Admin only, and not undoable.
 *
 * The contest's own query is dropped rather than invalidated: it is still
 * mounted while the screen navigates away, and refetching it would ask for
 * a row that no longer exists -- a 404, retried twice. Then every list and
 * count of contests, which all start with EVALUATIONS_KEY, and the shortlist.
 */
export function useDeleteEvaluation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (evaluationId: string) => api.evaluation.deleteEvaluation({ evaluationId }),
    onSuccess: async (_result, evaluationId) => {
      queryClient.removeQueries({ queryKey: [...EVALUATIONS_KEY, 'one', evaluationId] })
      await queryClient.invalidateQueries({ queryKey: EVALUATIONS_KEY })
      await queryClient.invalidateQueries({ queryKey: SHORTLIST_KEY })
    },
  })
}

export interface LabelChoice {
  state: string
  school: string
  coordinator: string
  /** A class number as text ("10" is Class X); '' is every class. */
  klass: string
  copies: number
}

export const LABELS_KEY = ['evaluation-labels'] as const

function choiceParams(choice: LabelChoice) {
  return {
    copies: choice.copies,
    ...(choice.state ? { state: choice.state } : {}),
    ...(choice.school ? { school: choice.school } : {}),
    ...(choice.coordinator ? { coordinator: choice.coordinator } : {}),
    ...(choice.klass ? { _class: Number(choice.klass) } : {}),
  }
}

/** What a label selection would print, and what can be selected (PT-010). */
export function useLabelSummary(evaluationId: string, choice: LabelChoice) {
  return useQuery({
    queryKey: [...LABELS_KEY, 'summary', evaluationId, choice] as const,
    queryFn: () => api.evaluation.labelSummary({ evaluationId, ...choiceParams(choice) }),
    placeholderData: (previous) => previous,
  })
}

export function useLabelRuns(evaluationId: string) {
  return useQuery({
    queryKey: [...LABELS_KEY, 'runs', evaluationId] as const,
    queryFn: () => api.evaluation.labelRuns({ evaluationId }),
  })
}

/**
 * The PDF's address. A plain link rather than a fetch: the browser's own
 * download keeps the filename from Content-Disposition and the cookie goes
 * with a same-origin GET, as the word list export does.
 */
export function labelPdfUrl(evaluationId: string, choice: LabelChoice, guides: boolean): string {
  const params = new URLSearchParams()
  // `_class` is the generated client's name for the `class` parameter.
  for (const [key, value] of Object.entries(choiceParams(choice))) {
    params.set(key === '_class' ? 'class' : key, String(value))
  }
  if (guides) params.set('guides', 'true')
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/labels.pdf?${params.toString()}`
}

export const LABEL_STUDENT_PAGE_SIZE = 24

/** One page of the selection's students with their codes, in print order. */
export function useLabelStudents(
  evaluationId: string,
  choice: LabelChoice,
  q: string,
  page: number,
) {
  const { copies: _copies, ...where } = choiceParams(choice)
  return useQuery({
    queryKey: [...LABELS_KEY, 'students', evaluationId, where, q, page] as const,
    queryFn: () =>
      api.evaluation.labelStudents({
        evaluationId,
        ...where,
        q,
        page,
        pageSize: LABEL_STUDENT_PAGE_SIZE,
      }),
    placeholderData: (previous) => previous,
  })
}

/** One student's label again, for a lost or spoilt sticker. */
export function labelReprintUrl(evaluationId: string, regNo: string, guides = false): string {
  const params = new URLSearchParams({ reg_no: regNo })
  if (guides) params.set('guides', 'true')
  return `/api/evaluations/${encodeURIComponent(evaluationId)}/labels.pdf?${params.toString()}`
}

/**
 * One student's sheets, from their row. With `override` false a label that
 * disagrees comes back as a warning and nothing is kept; sending the same
 * file with `override` true assigns it anyway.
 */
export function useUploadStudentSheets(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      studentId,
      file,
      override,
    }: {
      studentId: string
      file: File
      override: boolean
    }) =>
      api.evaluation.uploadStudentSheets({
        evaluationId,
        studentId,
        // Generated as `string`; the request builder appends a File as-is.
        formData: { file: file as unknown as string },
        override,
      }),
    onSuccess: async (result) => {
      if (!result.data.saved) return
      await queryClient.invalidateQueries({ queryKey: [...RECONCILE_KEY, evaluationId] })
      await queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
    },
  })
}
