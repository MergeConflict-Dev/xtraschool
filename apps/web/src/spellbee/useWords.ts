import type { WordIn, WordOut, WordPatch } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { PAGE_SIZE, type WordFilters } from './filters'

/**
 * Every words query starts with this prefix, so one invalidation after a
 * write refreshes the table whatever filter it is showing. Invalidating the
 * exact key instead would leave the other pages stale in the cache, and
 * paging back to one would show the word you just deleted.
 */
export const WORDS_KEY = ['words'] as const

export function wordsQueryKey(filters: WordFilters) {
  return [...WORDS_KEY, filters] as const
}

export function useWords(filters: WordFilters) {
  return useQuery({
    queryKey: wordsQueryKey(filters),
    queryFn: () =>
      api.spellbee.listWords({
        page: filters.page,
        pageSize: PAGE_SIZE,
        sort: filters.sort,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.level !== null ? { level: filters.level } : {}),
        ...(filters.classNumber !== null ? { classNumber: filters.classNumber } : {}),
        ...(filters.scope !== null ? { scope: filters.scope } : {}),
      }),
    // The previous page stays on screen while the next one loads, so paging
    // does not blink the table out and back. Without it every page change
    // unmounts the rows and the page jumps to the top.
    placeholderData: (previous) => previous,
  })
}

function useInvalidateWords() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: WORDS_KEY })
}

export function useCreateWord() {
  const invalidate = useInvalidateWords()
  return useMutation({
    mutationFn: (body: WordIn) => api.spellbee.createWord({ requestBody: body }),
    onSuccess: invalidate,
  })
}

export function useUpdateWord() {
  const invalidate = useInvalidateWords()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: WordPatch }) =>
      api.spellbee.updateWord({ wordId: id, requestBody: patch }),
    onSuccess: invalidate,
  })
}

export function useRemoveWord() {
  const invalidate = useInvalidateWords()
  return useMutation({
    mutationFn: (word: WordOut) => api.spellbee.deleteWord({ wordId: word.id }),
    onSuccess: invalidate,
  })
}

export function useImportWords() {
  const invalidate = useInvalidateWords()
  return useMutation({
    mutationFn: ({ file, dryRun }: { file: File; dryRun: boolean }) =>
      api.spellbee.importWords({
        // `Body_import_words.file` is generated as `string`, because
        // openapi-typescript-codegen renders `format: binary` that way. Its
        // own request builder checks `isBlob` and appends the File
        // untouched, so the value is right and only the type is wrong. The
        // cast is here, once, rather than in every caller.
        formData: { file: file as unknown as string },
        dryRun,
      }),
    onSuccess: (_result, variables) => {
      // A dry run changed nothing, so there is nothing to refetch — and
      // refetching anyway would make the preview look like it had applied.
      if (!variables.dryRun) void invalidate()
    },
  })
}
