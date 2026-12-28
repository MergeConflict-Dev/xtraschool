import { ApiError } from '@extraschool/api-client'
import { useEffect, useRef, useState } from 'react'

import { api, errorMessage } from '../api/client'
import { RefusedForAll, useUploadBatch } from './useBatches'

/**
 * Files sent from one choice. A school sends one file per child, so it has
 * hundreds; a hundred is about an hour on a school connection -- short
 * enough to watch through, and to send again after a dropped connection.
 * The API caps its check at the same number.
 */
export const MAX_FILES = 100

export interface Sending {
  /** 1-based: the file being sent now. */
  index: number
  total: number
  name: string
  fraction: number
}

export interface Outcome {
  sent: number
  /** In the contest already (same name and size), or chosen twice. */
  skipped: string[]
  failed: { name: string; reason: string }[]
  /** Left unsent: the person stopped, or the contest refused every file. */
  notSent: number
  stopped: boolean
  /** Why nothing more could be sent, when the contest refused the lot. */
  refused: string | null
  /** Chosen, but not a PDF, JPEG or PNG: left out. */
  notPdf: number
}

/** A choice that was refused before anything was sent. */
export interface Refusal {
  message: string
}

/** What a student's file may be: a PDF, or a photo as JPEG or PNG. */
export const ACCEPT = 'application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png'

function isAccepted(file: File) {
  return /\.(pdf|jpe?g|png)$/i.test(file.name.trim())
}

const keyOf = (name: string, size: number) => `${name.trim()}\u0000${size}`

/** The storage PUT fails with a plain Error that already says what happened. */
function reasonFor(error: unknown) {
  return error instanceof ApiError || !(error instanceof Error)
    ? errorMessage(error, 'The upload failed. Try again.')
    : error.message
}

/**
 * Sending a choice of students' files, one after another. Each is named
 * with the student's register number, which is what the API matches it by.
 *
 * Before sending, asks the contest which of them it already has (same name
 * and size) and skips those, so choosing the same folder again after a
 * dropped connection sends only what is missing -- instead of a second
 * entry for every child already in. One file failing does not stop the
 * rest; the outcome lists it, and choosing again sends just that one.
 */
export function useSendBundles(evaluationId: string) {
  const upload = useUploadBatch(evaluationId)
  const [sending, setSending] = useState<Sending | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const stopAsked = useRef(false)
  const [stopping, setStopping] = useState(false)
  const [checking, setChecking] = useState(false)

  // Closing the tab mid-way stops the sending; the browser asks first.
  const busy = checking || sending !== null
  useEffect(() => {
    if (!busy) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy])

  async function send(files: readonly File[]) {
    setOutcome(null)
    setRefusal(null)
    const pdfs = files.filter(isAccepted)
    const notPdf = files.length - pdfs.length
    if (pdfs.length === 0) {
      setRefusal({ message: 'Only PDF, JPEG or PNG files can be uploaded.' })
      return
    }
    if (pdfs.length > MAX_FILES) {
      setRefusal({
        message:
          `You chose ${pdfs.length} files. Choose up to ${MAX_FILES} at a time; ` +
          'send the rest once these are in.',
      })
      return
    }

    // The same file chosen twice (dragged in from two folders) goes once.
    const skipped: string[] = []
    const seen = new Set<string>()
    const unique = pdfs.filter((file) => {
      const key = keyOf(file.name, file.size)
      if (seen.has(key)) {
        skipped.push(file.name)
        return false
      }
      seen.add(key)
      return true
    })

    let already: Set<string>
    setChecking(true)
    try {
      const response = await api.evaluation.alreadyUploaded({
        evaluationId,
        requestBody: {
          files: unique.map((file) => ({ filename: file.name, size_bytes: file.size })),
        },
      })
      already = new Set(response.data.map((f) => keyOf(f.filename, f.size_bytes)))
    } catch (error) {
      setRefusal({
        message: errorMessage(
          error,
          'Could not check which of these are already uploaded. Nothing was sent; try again.',
        ),
      })
      return
    } finally {
      setChecking(false)
    }

    const toSend = unique.filter((file) => {
      if (!already.has(keyOf(file.name, file.size))) return true
      skipped.push(file.name)
      return false
    })

    const result: Outcome = {
      sent: 0,
      skipped,
      failed: [],
      notSent: 0,
      stopped: false,
      refused: null,
      notPdf,
    }
    stopAsked.current = false
    setStopping(false)

    for (const [at, file] of toSend.entries()) {
      if (stopAsked.current) {
        result.stopped = true
        result.notSent = toSend.length - at
        break
      }
      const step = { index: at + 1, total: toSend.length, name: file.name }
      setSending({ ...step, fraction: 0 })
      try {
        await upload.mutateAsync({
          file,
          onProgress: (fraction) => setSending({ ...step, fraction }),
        })
        result.sent += 1
      } catch (error) {
        if (error instanceof RefusedForAll) {
          // Closed, gone, or not allowed: every other file would meet the same.
          result.refused = reasonFor(error.cause)
          result.notSent = toSend.length - at
          break
        }
        result.failed.push({ name: file.name, reason: reasonFor(error) })
      }
    }
    setSending(null)
    setStopping(false)
    setOutcome(result)
  }

  function stop() {
    stopAsked.current = true
    setStopping(true)
  }

  return {
    send,
    /** Checking or sending: a second choice waits until this one is done. */
    busy,
    checking,
    sending,
    stopping,
    stop,
    outcome,
    refusal,
    dismiss: () => {
      setOutcome(null)
      setRefusal(null)
    },
  }
}

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`

/** One line: what happened to the choice. */
export function summary(outcome: Outcome): string {
  const parts: string[] = [`${files(outcome.sent)} sent`]
  if (outcome.skipped.length) parts.push(`${outcome.skipped.length} already uploaded, skipped`)
  if (outcome.failed.length) parts.push(`${outcome.failed.length} failed`)
  if (outcome.notSent) parts.push(`${outcome.notSent} not sent`)
  if (outcome.notPdf) parts.push(`${outcome.notPdf} not PDF, JPEG or PNG, left out`)
  return `${parts.join(' · ')}.`
}
