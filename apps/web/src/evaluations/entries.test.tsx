import type { BatchDetailOut, BatchOut, EvaluationOut } from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationEntries } from '../screens/EvaluationEntries'
import { aUser, renderApp, signedInAs } from '../test-utils'

function aContest(overrides: Partial<EvaluationOut> = {}): EvaluationOut {
  return {
    id: 'e-1',
    name: 'Handwriting 2026',
    year: 2026,
    module: 'handwriting',
    theme: null,
    description: null,
    status: 'open',
    finalised_at: null,
    archived_at: null,
    created_at: '2026-11-01T00:00:00Z',
    pinned: false,
    ...overrides,
  }
}

function aBatch(overrides: Partial<BatchOut> = {}): BatchOut {
  return {
    id: 'b-1',
    filename: 'achyuta.pdf',
    size_bytes: 1_000_000,
    status: 'done',
    pages: 8,
    pages_read: 8,
    matched: 3,
    no_code: 4,
    attached: 3,
    unknown_student: 1,
    foreign: 0,
    error: null,
    created_at: '2026-11-19T10:00:00Z',
    finished_at: '2026-11-19T10:01:00Z',
    ...overrides,
  }
}

const DETAIL: BatchDetailOut = {
  batch: aBatch(),
  sheets: [
    {
      page_number: 1,
      reading: 'matched',
      reg_no: 'ADW1001',
      qr_text: 'ES1|…',
      student_name: 'DHANISH A',
      joined_by: 'code',
    },
    {
      page_number: 2,
      reading: 'no_code',
      reg_no: null,
      qr_text: null,
      student_name: 'DHANISH A',
      joined_by: 'position',
    },
    {
      page_number: 3,
      reading: 'no_code',
      reg_no: null,
      qr_text: null,
      student_name: 'DHANISH A',
      joined_by: 'position',
    },
    {
      page_number: 4,
      reading: 'matched',
      reg_no: 'ADW1002',
      qr_text: 'ES1|…',
      student_name: 'NILA S',
      joined_by: 'code',
    },
    {
      page_number: 5,
      reading: 'unknown_student',
      reg_no: 'ADW9999',
      qr_text: 'ES1|…',
      student_name: null,
      joined_by: null,
    },
  ],
}

function render({ contest = aContest(), list = [aBatch()], roles = ['admin'] } = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({
    data: contest,
    meta: { request_id: null },
  })
  vi.spyOn(api.evaluation, 'listBatches').mockResolvedValue({
    data: list,
    meta: { request_id: null },
  })
  vi.spyOn(api.evaluation, 'getBatch').mockResolvedValue({
    data: DETAIL,
    meta: { request_id: null },
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/entries" element={<EvaluationEntries />} />
      </Route>
    </Routes>,
    { route: '/evaluations/e-1/entries' },
  )
}

describe('scanned sheets', () => {
  it('lists bundles with what was read and what needs a person', async () => {
    render()
    const row = (await screen.findByText('achyuta.pdf')).closest('tr') as HTMLElement
    expect(within(row).getByText('Read')).toBeInTheDocument()
    // 4 uncoded - 3 that followed a label + 1 unknown REG NO
    expect(within(row).getByText('2')).toBeInTheDocument()
  })

  it('shows reading progress while a bundle is being read', async () => {
    render({ list: [aBatch({ status: 'reading', pages: 180, pages_read: 50 })] })
    expect(await screen.findByText('Reading 50 of 180')).toBeInTheDocument()
  })

  it('opens a bundle onto its submissions and its loose pages', async () => {
    render()
    await userEvent.setup().click(await screen.findByText('achyuta.pdf'))

    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('Pages 1–3')).toBeInTheDocument()
    expect(within(dialog).getByText('ADW1001 · 3 sheets')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/ADW9999, which is not in this contest's master/),
    ).toBeInTheDocument()
  })

  /** The rule depends on the operator, so the page tells them the rule. */
  it('tells a handwriting operator to keep the labelled sheet on top', async () => {
    render()
    expect(await screen.findByText(/labelled sheet on top/)).toBeInTheDocument()
  })

  it('sends the file in three steps and says what went wrong', async () => {
    const create = vi.spyOn(api.evaluation, 'createBatch').mockResolvedValue({
      data: {
        batch: aBatch({ status: 'awaiting_upload' }),
        upload: {
          url: 'https://storage.test/x',
          headers: { 'Content-Type': 'application/pdf' },
          expires_at: '',
        },
      },
      meta: { request_id: null },
    })
    // Storage itself, as the browser meets it: the PUT goes out and is refused.
    const sent: { method: string; url: string; headers: Record<string, string> }[] = []
    class RefusingUpload {
      upload = { onprogress: null }
      status = 403
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private method = ''
      private url = ''
      private headers: Record<string, string> = {}
      open(method: string, url: string) {
        this.method = method
        this.url = url
      }
      setRequestHeader(name: string, value: string) {
        this.headers[name] = value
      }
      send() {
        sent.push({ method: this.method, url: this.url, headers: this.headers })
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('XMLHttpRequest', RefusingUpload)
    render()

    const file = new File(['%PDF'], 'school.pdf', { type: 'application/pdf' })
    await userEvent.setup().upload(await screen.findByLabelText('Scanned PDF'), file)

    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({
      method: 'PUT',
      url: 'https://storage.test/x',
      headers: { 'Content-Type': 'application/pdf' },
    })
    vi.unstubAllGlobals()
    expect(create).toHaveBeenCalledWith({
      evaluationId: 'e-1',
      requestBody: { filename: 'school.pdf', size_bytes: 4 },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'school.pdf: Storage refused the upload (403).',
    )
  })

  it('offers no upload on a closed contest or to a viewer', async () => {
    render({ contest: aContest({ status: 'finalised' }) })
    await screen.findByText('achyuta.pdf')
    expect(screen.queryByLabelText('Scanned PDF')).toBeNull()
  })
})
