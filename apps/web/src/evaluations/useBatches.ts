import { ApiError, type BatchOut } from '@extraschool/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../api/client'
import { FOLDERS_KEY } from './useEvaluations'

export const BATCHES_KEY = ['evaluation-batches'] as const

/**
 * Every entries query starts here (useEntries). Kept beside BATCHES_KEY
 * because an upload changes both: where the queue runs in-process, the
 * whole bundle has been read by the time the upload's last request returns.
 */
export const ENTRIES_KEY = ['evaluation-entries'] as const

const ACTIVE = new Set(['awaiting_upload', 'queued', 'reading'])

export function isActive(batch: BatchOut): boolean {
  return ACTIVE.has(batch.status)
}

/**
 * Every batch uploaded to a contest, re-read every two seconds while any of
 * them is still being read -- the reader works a chunk at a time and the
 * counts move as it goes -- and not at all once they are finished.
 */
export function useBatches(evaluationId: string) {
  return useQuery({
    queryKey: [...BATCHES_KEY, evaluationId] as const,
    queryFn: () => api.evaluation.listBatches({ evaluationId }),
    refetchInterval: (query) => ((query.state.data?.data ?? []).some(isActive) ? 2000 : false),
  })
}

export function useBatch(evaluationId: string, batchId: string | null) {
  return useQuery({
    queryKey: [...BATCHES_KEY, evaluationId, 'one', batchId] as const,
    queryFn: () => api.evaluation.getBatch({ evaluationId, batchId: batchId ?? '' }),
    enabled: batchId !== null,
    refetchInterval: (query) => {
      const batch = query.state.data?.data.batch
      return batch && isActive(batch) ? 2000 : false
    },
  })
}

/**
 * PUT the file to the signed URL, reporting progress.
 *
 * XMLHttpRequest rather than fetch, because fetch still cannot report
 * upload progress, and a 150 MB scan that shows nothing for a minute looks
 * like a page that has hung.
 */
export function putFile(
  url: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve()
      else reject(new Error(`Storage refused the upload (${request.status}).`))
    }
    request.onerror = () =>
      reject(new Error('The upload was interrupted. Check the connection and try again.'))
    request.send(file)
  })
}

/**
 * Starting a batch was refused for a reason every other file would meet
 * too: signed out, not allowed, the contest gone or closed. A run of files
 * stops here rather than failing the same way a hundred times.
 */
export class RefusedForAll extends Error {
  constructor(cause: unknown) {
    super('The contest refused the upload.', { cause })
    this.name = 'RefusedForAll'
  }
}

const REFUSED_FOR_ALL = new Set([401, 403, 404, 409])

/** The three steps: make the batch, send the file, say it has arrived. */
export function useUploadBatch(evaluationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      file,
      onProgress,
    }: {
      file: File
      onProgress: (fraction: number) => void
    }) => {
      const created = await api.evaluation
        .createBatch({
          evaluationId,
          requestBody: { filename: file.name, size_bytes: file.size },
        })
        .catch((error: unknown) => {
          if (error instanceof ApiError && REFUSED_FOR_ALL.has(error.status)) {
            throw new RefusedForAll(error)
          }
          throw error
        })
      const { batch, upload } = created.data
      await queryClient.invalidateQueries({ queryKey: [...BATCHES_KEY, evaluationId] })
      await putFile(upload.url, file, upload.headers, onProgress)
      return api.evaluation.markUploaded({ evaluationId, batchId: batch.id })
    },
    // Not awaited: mutateAsync waits for onSettled, and a run of a hundred
    // files would otherwise wait for three lists to reload between each.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [...BATCHES_KEY, evaluationId] })
      void queryClient.invalidateQueries({ queryKey: [...FOLDERS_KEY, evaluationId] })
      void queryClient.invalidateQueries({ queryKey: [...ENTRIES_KEY, evaluationId] })
    },
  })
}
