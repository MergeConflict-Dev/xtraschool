import type {
  BatchDetailOut,
  BatchOut,
  EntryOut,
  EvaluationOut,
  SheetDetailOut,
  TileOut,
} from '@extraschool/api-client'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { RequireAuth } from '../auth/guards'
import { EvaluationEntries } from '../screens/EvaluationEntries'
import { anApiError, aUser, renderApp, signedInAs } from '../test-utils'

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

function aTile(overrides: Partial<TileOut> = {}): TileOut {
  return {
    id: 'en-1',
    kind: 'matched',
    student_id: 's-1',
    name: 'DHANISH A',
    reg_no: 'ADW1001',
    class_label: 'I - A1',
    school: 'ACHYUTA PUBLIC SCHOOL',
    state: 'TAMIL NADU',
    sheet_count: 1,
    sheet_id: 'sh-1',
    thumb_url: 'https://storage.googleapis.com/bucket/sh-1-thumb.jpg?sig',
    page_number: 1,
    batch_id: 'b-1',
    filename: 'achyuta.pdf',
    created_at: '2026-11-19T10:00:00Z',
    ...overrides,
  }
}

const TILES: TileOut[] = [
  aTile({ sheet_count: 3 }),
  aTile({
    id: 'en-2',
    kind: 'duplicate',
    name: 'NILA S',
    reg_no: 'ADW1002',
    sheet_id: 'sh-4',
  }),
  aTile({
    id: 'sh-9',
    kind: 'unknown',
    student_id: null,
    name: null,
    reg_no: 'ADW9999',
    class_label: null,
    school: null,
    state: null,
    sheet_id: 'sh-9',
    page_number: 9,
  }),
]

const STUDENT = {
  id: 's-2',
  name: 'NILA S',
  reg_no: 'ADW1002',
  class_label: 'I - A1',
  school: 'ACHYUTA PUBLIC SCHOOL',
  state: 'TAMIL NADU',
}

const ENTRY: EntryOut = {
  id: 'en-2',
  student: STUDENT,
  sheet_count: 1,
  duplicate: true,
  batch_id: 'b-1',
  filename: 'achyuta.pdf',
  created_at: '2026-11-19T10:00:00Z',
  pages: [
    {
      id: 'sh-4',
      page_number: 4,
      reading: 'matched',
      reg_no: 'ADW1002',
      joined_by: 'code',
      image_url: 'https://storage.googleapis.com/bucket/sh-4.jpg?sig',
    },
  ],
  others: [{ id: 'en-3', sheet_count: 1, created_at: '2026-11-19T11:00:00Z' }],
}

const LOOSE: SheetDetailOut = {
  id: 'sh-9',
  page_number: 9,
  reading: 'no_code',
  reg_no: null,
  qr_text: null,
  joined_by: null,
  entry_id: null,
  batch_id: 'b-1',
  filename: 'achyuta.pdf',
  created_at: '2026-11-19T10:00:00Z',
  image_url: 'https://storage.googleapis.com/bucket/sh-9.jpg?sig',
  previous_student: { ...STUDENT, id: 's-1', name: 'DHANISH A', reg_no: 'ADW1001' },
}

const META = { request_id: null }

function render({
  contest = aContest(),
  list = [aBatch()],
  roles = ['admin'],
  tiles = TILES,
  route = '/evaluations/e-1/entries',
} = {}) {
  signedInAs(aUser({ roles: roles as never }))
  vi.spyOn(api.evaluation, 'getEvaluation').mockResolvedValue({ data: contest, meta: META })
  vi.spyOn(api.evaluation, 'listBatches').mockResolvedValue({ data: list, meta: META })
  vi.spyOn(api.evaluation, 'getBatch').mockResolvedValue({ data: DETAIL, meta: META })
  const listEntries = vi.spyOn(api.evaluation, 'listEntries').mockResolvedValue({
    data: tiles,
    meta: { request_id: null, total: tiles.length, has_more: false, next_cursor: null },
  })
  vi.spyOn(api.evaluation, 'entryCounts').mockResolvedValue({
    data: { matched: 1, duplicate: 2, unknown: 1, no_code: 0 },
    meta: META,
  })
  vi.spyOn(api.evaluation, 'getEntry').mockResolvedValue({ data: ENTRY, meta: META })
  vi.spyOn(api.evaluation, 'getSheet').mockResolvedValue({ data: LOOSE, meta: META })
  vi.spyOn(api.evaluation, 'entryScoreOptions').mockResolvedValue({
    data: { sections: [], regions: [], schools: [], coordinators: ['RAVI KUMAR', ''] },
    meta: META,
  })
  renderApp(
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/evaluations/:evaluationId/entries" element={<EvaluationEntries />} />
      </Route>
    </Routes>,
    { route },
  )
  return { listEntries }
}

describe('scanned sheets', () => {
  it('lists no uploads, but says while one is being read', async () => {
    render({ list: [aBatch({ status: 'reading', pages: 180, pages_read: 50 })] })
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Reading 1 file · 50 of 180 pages read',
    )
    expect(screen.queryByRole('tab', { name: /Uploaded bundles/ })).not.toBeInTheDocument()
  })

  it('names a file that could not be read until it is sent again', async () => {
    const broken = aBatch({
      id: 'b-9',
      filename: 'broken.pdf',
      status: 'failed',
      error: 'Not a PDF.',
    })
    render({ list: [broken] })
    expect(await screen.findByRole('alert')).toHaveTextContent('broken.pdf — Not a PDF.')
  })

  it('drops a failed file once the same name has been read', async () => {
    const broken = aBatch({
      id: 'b-9',
      filename: 'broken.pdf',
      status: 'failed',
      error: 'Not a PDF.',
    })
    render({ list: [aBatch({ filename: 'broken.pdf' }), broken] })
    await screen.findByText("Upload students' files")
    expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument()
  })

  /** The name is the match, so the page marks the rule like a required field. */
  it('marks the register-number naming rule where files are chosen', async () => {
    render()
    const rule = await screen.findByText(/Name each file with the student.s register number/)
    expect(rule.closest('.es-bundleUp__rule')).toHaveTextContent('*')
    const input = screen.getByLabelText("Students' files")
    expect(input).toHaveAttribute('aria-describedby', 'es-bundleUp-rule')
    expect(input).toHaveAttribute('accept', expect.stringContaining('.jpg'))
    expect(screen.queryByText(/labelled sheet/)).toBeNull()
  })

  it('sends the file in three steps and says what went wrong', async () => {
    vi.spyOn(api.evaluation, 'alreadyUploaded').mockResolvedValue({ data: [], meta: META })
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
    await userEvent.setup().upload(await screen.findByLabelText("Students' files"), file)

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
    await screen.findByRole('tab', { name: /All/ })
    expect(screen.queryByLabelText("Students' files")).toBeNull()
  })
})

describe('entries (PT-014)', () => {
  it('shows each submission and loose page as a tile, with counts per kind', async () => {
    render()

    expect(await screen.findByText('DHANISH A')).toBeInTheDocument()
    expect(screen.getByText('3 sheets')).toBeInTheDocument()
    expect(screen.getByText('Label says ADW9999')).toBeInTheDocument()
    const thumbs = document.querySelectorAll('.es-ecard img')
    expect(thumbs[0]).toHaveAttribute(
      'src',
      'https://storage.googleapis.com/bucket/sh-1-thumb.jpg?sig',
    )
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Duplicates/ })).toHaveTextContent('Duplicates2'),
    )
    expect(screen.getByRole('tab', { name: /^All/ })).toHaveTextContent('All4')
  })

  it('narrows to one kind from its segment', async () => {
    const { listEntries } = render()

    await userEvent.setup().click(await screen.findByRole('tab', { name: /Unmatched/ }))
    await waitFor(() =>
      expect(listEntries).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'unknown', page: 1, pageSize: 24 }),
      ),
    )
  })

  it('narrows to the students with no coordinator', async () => {
    const { listEntries } = render()
    await userEvent
      .setup()
      .selectOptions(await screen.findByLabelText('Coordinator'), 'No coordinator')
    await waitFor(() =>
      expect(listEntries).toHaveBeenLastCalledWith(
        expect.objectContaining({ coordinator: '', page: 1 }),
      ),
    )
  })

  it('keeps one of a duplicate after a confirmation', async () => {
    const keep = vi
      .spyOn(api.evaluation, 'keepEntry')
      .mockResolvedValue({ data: { ok: true }, meta: META })
    render()
    const user = userEvent.setup()

    await user.click(await screen.findByText('NILA S'))
    const panel = await screen.findByRole('dialog')
    expect(await within(panel).findByText(/has 2 submissions/)).toBeInTheDocument()
    expect(within(panel).getByAltText('Page 4 of achyuta.pdf')).toHaveAttribute(
      'src',
      'https://storage.googleapis.com/bucket/sh-4.jpg?sig',
    )

    await user.click(within(panel).getByRole('button', { name: 'Keep this one' }))
    expect(keep).not.toHaveBeenCalled()
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Keep this one' }))
    await waitFor(() => expect(keep).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-2' }))
  })

  it('offers a loose page to the student whose page came before it', async () => {
    const assign = vi
      .spyOn(api.evaluation, 'assignSheet')
      .mockResolvedValue({ data: { entry_id: 'en-1' }, meta: META })
    render()
    const user = userEvent.setup()

    await user.click(await screen.findByText('Label says ADW9999'))
    const panel = await screen.findByRole('dialog')
    await user.click(await within(panel).findByRole('button', { name: 'Give to DHANISH A' }))

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith({
        evaluationId: 'e-1',
        sheetId: 'sh-9',
        requestBody: { student_id: 's-1' },
      }),
    )
  })

  it('shows an unmatched file as one tile, named by its file, and gives it whole', async () => {
    const file = aTile({
      id: 'sh-20',
      sheet_id: 'sh-20',
      kind: 'unknown',
      student_id: null,
      name: null,
      reg_no: 'ADW9999',
      class_label: null,
      school: null,
      state: null,
      sheet_count: 3,
      filename: 'ADW9999 (2).pdf',
      match_by: 'filename',
    })
    render({ tiles: [file] })
    vi.spyOn(api.evaluation, 'getSheet').mockResolvedValue({
      data: {
        ...LOOSE,
        id: 'sh-20',
        page_number: 1,
        reading: 'unknown_student',
        reg_no: 'ADW9999',
        filename: 'ADW9999 (2).pdf',
        match_by: 'filename',
        file_pages: 3,
      },
      meta: META,
    })
    const user = userEvent.setup()

    const tile = (await screen.findByText('ADW9999')).closest('.es-ecard')
    expect(tile).toHaveTextContent('Unmatched')
    expect(tile).toHaveTextContent('3 pages')
    expect(tile).not.toHaveTextContent('3 sheets')
    // Only old QR bundles had pages with no label: nothing to filter here.
    expect(screen.queryByRole('tab', { name: /No label/ })).toBeNull()

    await user.click(screen.getByText('ADW9999'))
    const panel = await screen.findByRole('dialog')
    expect(
      await within(panel).findByRole('heading', { name: 'Give the file to a student' }),
    ).toBeInTheDocument()
    expect(panel).toHaveTextContent('No match for ADW9999')
    expect(panel).toHaveTextContent('is not a register number')
    expect(panel).toHaveTextContent('all 3 pages of the file go together')
    // The page before is the same file's: no "give to the previous student".
    expect(within(panel).queryByRole('button', { name: /Give to DHANISH A/ })).toBeNull()
  })

  it('lets a viewer look but not change anything', async () => {
    render({ roles: ['viewer'] })
    const user = userEvent.setup()

    await user.click(await screen.findByText('NILA S'))
    const panel = await screen.findByRole('dialog')
    await within(panel).findByText(/has 2 submissions/)
    expect(within(panel).queryByRole('button', { name: 'Keep this one' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'Remove submission' })).toBeNull()
  })

  it('removes the ticked entries together, a submission and a loose page each their own way', async () => {
    const deleteEntry = vi
      .spyOn(api.evaluation, 'deleteEntry')
      .mockResolvedValue({ data: { ok: true }, meta: META })
    const deleteSheet = vi
      .spyOn(api.evaluation, 'deleteSheet')
      .mockResolvedValue({ data: { ok: true }, meta: META })
    render()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('checkbox', { name: 'Select NILA S' }))
    await user.click(screen.getByRole('checkbox', { name: 'Select Label says ADW9999' }))
    expect(screen.getByText('2 entries selected')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove 2 entries' }))
    expect(deleteEntry).not.toHaveBeenCalled()
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }))

    await waitFor(() =>
      expect(deleteEntry).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-2' }),
    )
    expect(deleteSheet).toHaveBeenCalledWith({ evaluationId: 'e-1', sheetId: 'sh-9' })
    expect(deleteEntry).toHaveBeenCalledTimes(1)
  })

  it('selects every card on the page at once, and clears them', async () => {
    render()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('checkbox', { name: /Select all 3/ }))
    expect(screen.getByText('3 entries selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByText(/entries selected/)).toBeNull()
  })

  it('removes one card from its own bin', async () => {
    const deleteEntry = vi
      .spyOn(api.evaluation, 'deleteEntry')
      .mockResolvedValue({ data: { ok: true }, meta: META })
    render()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Remove DHANISH A' }))
    const confirm = await screen.findByRole('alertdialog')
    expect(within(confirm).getByText('Remove DHANISH A?')).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(deleteEntry).toHaveBeenCalledWith({ evaluationId: 'e-1', entryId: 'en-1' }),
    )
  })

  it('offers no ticking or removing to a viewer', async () => {
    render({ roles: ['viewer'] })
    await screen.findByText('DHANISH A')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
  })

  it('says what to do when nothing has been uploaded', async () => {
    render({ tiles: [] })
    expect(await screen.findByText(/Upload students' files above/)).toBeInTheDocument()
  })
})

/**
 * Storage as the browser meets it, for a run of files: each PUT succeeds
 * unless its URL is in `refuse`, and with `hold` set it waits to be let go.
 */
function fakeStorage({ refuse = [] as string[], hold = false } = {}) {
  const sent: string[] = []
  const waiting: (() => void)[] = []
  class Storage {
    upload = { onprogress: null }
    status = 200
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private url = ''
    open(_method: string, url: string) {
      this.url = url
    }
    setRequestHeader() {}
    send() {
      sent.push(this.url)
      this.status = refuse.includes(this.url) ? 403 : 200
      const finish = () => this.onload?.()
      if (hold) waiting.push(finish)
      else queueMicrotask(finish)
    }
  }
  vi.stubGlobal('XMLHttpRequest', Storage)
  return { sent, release: () => waiting.splice(0).forEach((finish) => finish()) }
}

function stubBatchApi() {
  const create = vi.spyOn(api.evaluation, 'createBatch').mockImplementation(
    ({ requestBody }) =>
      Promise.resolve({
        data: {
          batch: aBatch({ status: 'awaiting_upload', filename: requestBody.filename }),
          upload: {
            url: `https://storage.test/${requestBody.filename}`,
            headers: {},
            expires_at: '',
          },
        },
        meta: META,
      }) as never,
  )
  vi.spyOn(api.evaluation, 'markUploaded').mockResolvedValue({
    data: aBatch({ status: 'queued' }),
    meta: META,
  })
  return { create }
}

const pdf = (name: string, size = 4) =>
  new File(['%'.repeat(size)], name, { type: 'application/pdf' })

describe('sending many bundles at once', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refuses more than 100 PDFs before sending any', async () => {
    const { create } = stubBatchApi()
    const already = vi.spyOn(api.evaluation, 'alreadyUploaded')
    render()
    const files = Array.from({ length: 101 }, (_, i) => pdf(`ADW${1000 + i}.pdf`))
    await userEvent.setup().upload(await screen.findByLabelText("Students' files"), files)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You chose 101 files. Choose up to 100 at a time',
    )
    expect(already).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('skips what the contest already has and keeps going past a failure', async () => {
    const { create } = stubBatchApi()
    const already = vi.spyOn(api.evaluation, 'alreadyUploaded').mockResolvedValue({
      data: [{ filename: 'a.pdf', size_bytes: 4, uploaded_at: '2026-12-01T10:00:00Z' }],
      meta: META,
    })
    const storage = fakeStorage({ refuse: ['https://storage.test/bad.pdf'] })
    render()

    await userEvent.setup().upload(await screen.findByLabelText("Students' files"), [
      pdf('a.pdf'),
      pdf('b.pdf'),
      pdf('bad.pdf'),
      pdf('c.pdf'),
      // A re-scan under a sent file's name is a different size: it goes.
      pdf('a.pdf', 9),
    ])

    const outcome = await screen.findByRole('alert')
    expect(outcome).toHaveTextContent('3 files sent · 1 already uploaded, skipped · 1 failed.')
    expect(outcome).toHaveTextContent('bad.pdf: Storage refused the upload (403).')
    expect(already).toHaveBeenCalledWith({
      evaluationId: 'e-1',
      requestBody: {
        files: [
          { filename: 'a.pdf', size_bytes: 4 },
          { filename: 'b.pdf', size_bytes: 4 },
          { filename: 'bad.pdf', size_bytes: 4 },
          { filename: 'c.pdf', size_bytes: 4 },
          { filename: 'a.pdf', size_bytes: 9 },
        ],
      },
    })
    expect(create.mock.calls.map(([call]) => call.requestBody.filename)).toEqual([
      'b.pdf',
      'bad.pdf',
      'c.pdf',
      'a.pdf',
    ])
    expect(storage.sent).toHaveLength(4)
  })

  it('stops at the first file when the contest refuses them all', async () => {
    const create = vi
      .spyOn(api.evaluation, 'createBatch')
      .mockRejectedValue(anApiError('conflict', 409))
    vi.spyOn(api.evaluation, 'alreadyUploaded').mockResolvedValue({ data: [], meta: META })
    render()

    await userEvent
      .setup()
      .upload(await screen.findByLabelText("Students' files"), [
        pdf('a.pdf'),
        pdf('b.pdf'),
        pdf('c.pdf'),
      ])

    const outcome = await screen.findByRole('alert')
    expect(outcome).toHaveTextContent('0 files sent · 3 not sent.')
    expect(outcome).toHaveTextContent('stub: conflict')
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('counts the files as it goes, can be stopped, and holds the tab open meanwhile', async () => {
    const { create } = stubBatchApi()
    vi.spyOn(api.evaluation, 'alreadyUploaded').mockResolvedValue({ data: [], meta: META })
    const storage = fakeStorage({ hold: true })
    render()
    const user = userEvent.setup()

    await user.upload(await screen.findByLabelText("Students' files"), [
      pdf('a.pdf'),
      pdf('b.pdf'),
      pdf('c.pdf'),
    ])
    expect(await screen.findByText(/Sending 1 of 3 · a\.pdf/)).toBeInTheDocument()

    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(screen.getByRole('button', { name: /stopping after this file/i })).toBeDisabled()
    storage.release()

    expect(await screen.findByText(/1 file sent · 2 not sent\./)).toBeInTheDocument()
    expect(screen.getByText(/Stopped\. Choose the same files again/)).toBeInTheDocument()
    expect(create).toHaveBeenCalledTimes(1)

    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })
})
