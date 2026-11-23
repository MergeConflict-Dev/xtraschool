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

/**
 * The counts on the cards above the table.
 *
 * Keyed without `page` or `sort`, deliberately. Neither changes what
 * matches, so including them would refetch the same four numbers on every
 * page turn and make the cards flicker while the rows did not.
 *
 * It sits under WORDS_KEY so the one invalidation after a write refreshes
 * the cards along with the table -- adding a word and watching the total
 * stay put would be worse than having no cards at all.
 */
export function wordStatsQueryKey(filters: WordFilters) {
  return [
    ...WORDS_KEY,
    'stats',
    { q: filters.q, level: filters.level, classNumber: filters.classNumber, scope: filters.scope },
  ] as const
}

export function useWordStats(filters: WordFilters) {
  return useQuery({
    queryKey: wordStatsQueryKey(filters),
    queryFn: () =>
      api.spellbee.wordStats({
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.level !== null ? { level: filters.level } : {}),
        ...(filters.classNumber !== null ? { classNumber: filters.classNumber } : {}),
        ...(filters.scope !== null ? { scope: filters.scope } : {}),
      }),
    // Same reason as the table: keep the last numbers up while the next
    // ones load, rather than blanking the cards on every keystroke.
    placeholderData: (previous) => previous,
  })
}

/**
 * How often the progress line asks again while words are still being
 * spoken. Generation runs at roughly two words a second, so a spreadsheet
 * of six hundred takes minutes: slow enough that five seconds feels live,
 * and long enough that a portal left open all afternoon is not a load.
 */
const AUDIO_POLL_MS = 5000

/**
 * How much of the word list has an Indian voice yet.
 *
 * Under WORDS_KEY, so adding or importing words moves the denominator the
 * moment the write lands rather than up to five seconds later -- uploading
 * six hundred words and watching the line still say "all ready" would be
 * worse than showing nothing.
 *
 * Unfiltered, unlike the cards. The question is whether the list is ready
 * to run a contest on, and an answer narrowed to the current filter would
 * say yes while another class was still generating.
 *
 * Polling is the one thing here that is not demand-driven, so it stops
 * itself: `refetchInterval` returns false once the last word is spoken,
 * and nothing asks again until a write invalidates the key.
 */
export const WORD_AUDIO_KEY = [...WORDS_KEY, 'audio'] as const

export function useAudioProgress() {
  return useQuery({
    queryKey: WORD_AUDIO_KEY,
    queryFn: () => api.spellbee.audioProgress(),
    refetchInterval: (query) => (query.state.data?.data.done ? false : AUDIO_POLL_MS),
    // Keep the last numbers on screen through a refetch, so the bar does
    // not blink out and back every five seconds.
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
