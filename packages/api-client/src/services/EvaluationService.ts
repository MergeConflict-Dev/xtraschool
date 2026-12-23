/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { AcceptIn } from '../models/AcceptIn';
import type { AssignIn } from '../models/AssignIn';
import type { BatchIn } from '../models/BatchIn';
import type { Body_upload_master } from '../models/Body_upload_master';
import type { Body_upload_student_sheets } from '../models/Body_upload_student_sheets';
import type { Envelope_Acknowledged_ } from '../models/Envelope_Acknowledged_';
import type { Envelope_AssignedOut_ } from '../models/Envelope_AssignedOut_';
import type { Envelope_AuditOptionsOut_ } from '../models/Envelope_AuditOptionsOut_';
import type { Envelope_BatchDetailOut_ } from '../models/Envelope_BatchDetailOut_';
import type { Envelope_BatchOut_ } from '../models/Envelope_BatchOut_';
import type { Envelope_BulkOut_ } from '../models/Envelope_BulkOut_';
import type { Envelope_DashboardOut_ } from '../models/Envelope_DashboardOut_';
import type { Envelope_EntryCountsOut_ } from '../models/Envelope_EntryCountsOut_';
import type { Envelope_EntryOptionsOut_ } from '../models/Envelope_EntryOptionsOut_';
import type { Envelope_EntryOut_ } from '../models/Envelope_EntryOut_';
import type { Envelope_EvaluateOut_ } from '../models/Envelope_EvaluateOut_';
import type { Envelope_EvaluationOut_ } from '../models/Envelope_EvaluationOut_';
import type { Envelope_FolderOut_ } from '../models/Envelope_FolderOut_';
import type { Envelope_HumanCheckOut_ } from '../models/Envelope_HumanCheckOut_';
import type { Envelope_LabelSummaryOut_ } from '../models/Envelope_LabelSummaryOut_';
import type { Envelope_list_AlreadyOut__ } from '../models/Envelope_list_AlreadyOut__';
import type { Envelope_list_BatchOut__ } from '../models/Envelope_list_BatchOut__';
import type { Envelope_list_EvaluationOut__ } from '../models/Envelope_list_EvaluationOut__';
import type { Envelope_list_FolderNode__ } from '../models/Envelope_list_FolderNode__';
import type { Envelope_list_FolderOut__ } from '../models/Envelope_list_FolderOut__';
import type { Envelope_list_PrintRunOut__ } from '../models/Envelope_list_PrintRunOut__';
import type { Envelope_list_VersionOut__ } from '../models/Envelope_list_VersionOut__';
import type { Envelope_MasterReportOut_ } from '../models/Envelope_MasterReportOut_';
import type { Envelope_NewBatchOut_ } from '../models/Envelope_NewBatchOut_';
import type { Envelope_PaperOut_ } from '../models/Envelope_PaperOut_';
import type { Envelope_PaperSavedOut_ } from '../models/Envelope_PaperSavedOut_';
import type { Envelope_ReconcileOut_ } from '../models/Envelope_ReconcileOut_';
import type { Envelope_RemovedOut_ } from '../models/Envelope_RemovedOut_';
import type { Envelope_ReportOut_ } from '../models/Envelope_ReportOut_';
import type { Envelope_ResultsOut_ } from '../models/Envelope_ResultsOut_';
import type { Envelope_ReviewOut_ } from '../models/Envelope_ReviewOut_';
import type { Envelope_RubricsOut_ } from '../models/Envelope_RubricsOut_';
import type { Envelope_RuleOut_ } from '../models/Envelope_RuleOut_';
import type { Envelope_RunOut_ } from '../models/Envelope_RunOut_';
import type { Envelope_ScoredOut_ } from '../models/Envelope_ScoredOut_';
import type { Envelope_SheetDetailOut_ } from '../models/Envelope_SheetDetailOut_';
import type { Envelope_StudentsRemovedOut_ } from '../models/Envelope_StudentsRemovedOut_';
import type { Envelope_StudentUploadOut_ } from '../models/Envelope_StudentUploadOut_';
import type { EvaluationIn } from '../models/EvaluationIn';
import type { EvaluationPatch } from '../models/EvaluationPatch';
import type { EvaluationStatus } from '../models/EvaluationStatus';
import type { FilesIn } from '../models/FilesIn';
import type { FlagIn } from '../models/FlagIn';
import type { FolderIn } from '../models/FolderIn';
import type { FolderPatch } from '../models/FolderPatch';
import type { MarksIn } from '../models/MarksIn';
import type { Module } from '../models/Module';
import type { Page_AuditLineOut_ } from '../models/Page_AuditLineOut_';
import type { Page_CardOut_ } from '../models/Page_CardOut_';
import type { Page_EntryScoreOut_ } from '../models/Page_EntryScoreOut_';
import type { Page_EvaluationOut_ } from '../models/Page_EvaluationOut_';
import type { Page_LabelStudentOut_ } from '../models/Page_LabelStudentOut_';
import type { Page_StudentRowOut_ } from '../models/Page_StudentRowOut_';
import type { Page_TileOut_ } from '../models/Page_TileOut_';
import type { PaperIn } from '../models/PaperIn';
import type { RemoveMarksIn } from '../models/RemoveMarksIn';
import type { RemoveStudentsIn } from '../models/RemoveStudentsIn';
import type { RevaluateIn } from '../models/RevaluateIn';
import type { RuleIn } from '../models/RuleIn';
import type { StartRunIn } from '../models/StartRunIn';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class EvaluationService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * List contests
   * Every contest this person may see.
   *
   * Scoped by grant rather than by a permission dependency. The route names
   * no evaluation, so `load_roles` would see global grants only, and an
   * Evaluator whose one grant is on a single contest would be refused the
   * list and left with no way to reach it.
   *
   * There is no `state` filter yet. A contest's states are the states of its
   * students, and students arrive with PT-006 -- a filter over a table that
   * does not exist would be a parameter that silently matches everything.
   * @returns Page_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public listEvaluations({
    q,
    year,
    module,
    status,
    page,
    pageSize = 20,
    limit = 25,
    cursor,
    sort,
    includeTotal = false,
  }: {
    /**
     * Part of a name or a theme.
     */
    q?: (string | null),
    year?: (number | null),
    module?: (Module | null),
    /**
     * Archived contests are included by default.
     */
    status?: (EvaluationStatus | null),
    /**
     * Numbered pages instead of a cursor, for the portal's table. Section 3.2 allows this for admin tables; past the row ceiling in api/pagination.py it is a 422. Ignores ?cursor=.
     */
    page?: (number | null),
    pageSize?: number,
    /**
     * How many rows to return. At most 200.
     */
    limit?: number,
    /**
     * From meta.next_cursor of the previous page.
     */
    cursor?: (string | null),
    /**
     * Comma-separated whitelisted fields, each optionally prefixed with '-' for descending. For example: -level,word
     */
    sort?: (string | null),
    /**
     * Also count every match. Costs a second query.
     */
    includeTotal?: boolean,
  }): CancelablePromise<Page_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations',
      query: {
        'q': q,
        'year': year,
        'module': module,
        'status': status,
        'page': page,
        'page_size': pageSize,
        'limit': limit,
        'cursor': cursor,
        'sort': sort,
        'include_total': includeTotal,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Create a contest
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public createEvaluation({
    requestBody,
  }: {
    requestBody: EvaluationIn,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Pinned and recently opened
   * What this person was last working on.
   *
   * No permission dependency, because there is no evaluation in the path to
   * scope one against -- `visible_to` does the work instead, and a reader
   * with no grant anywhere gets an empty list rather than a 403.
   * @returns Envelope_list_EvaluationOut__ Successful Response
   * @throws ApiError
   */
  public shortlist(): CancelablePromise<Envelope_list_EvaluationOut__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/shortlist',
    });
  }
  /**
   * Delete a contest
   * The contest and everything in it: students, folders, papers, sheets,
   * marks, runs, labels printed, pins and grants. Its files in the bucket
   * follow in the background.
   *
   * Admin only, on a global grant. Not undoable -- `archive` is. Refused with
   * 409 while a marking run is going.
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public deleteEvaluation({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One contest
   * Opening a contest is what makes it 'recent' for this person.
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public getEvaluation({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Edit a contest
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public updateEvaluation({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: EvaluationPatch,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'PATCH',
      url: '/api/evaluations/{evaluation_id}',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Archive a contest
   * Put it away. `reopen` brings it back -- see the service.
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public archive({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/archive',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * What was done to this contest
   * @returns Page_AuditLineOut_ Successful Response
   * @throws ApiError
   */
  public auditLines({
    evaluationId,
    page = 1,
    pageSize = 50,
    actor,
    action,
    from,
    to,
    q = '',
  }: {
    evaluationId: string,
    page?: number,
    pageSize?: number,
    /**
     * One person's lines.
     */
    actor?: (string | null),
    /**
     * An action, or a family of them: "mark".
     */
    action?: (string | null),
    /**
     * From this day.
     */
    from?: (string | null),
    /**
     * To this day, inclusive.
     */
    to?: (string | null),
    /**
     * Who or what it was about.
     */
    q?: string,
  }): CancelablePromise<Page_AuditLineOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/audit',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'page': page,
        'page_size': pageSize,
        'actor': actor,
        'action': action,
        'from': from,
        'to': to,
        'q': q,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The audit log as CSV
   * @returns any Successful Response
   * @throws ApiError
   */
  public auditCsv({
    evaluationId,
    actor,
    action,
    from,
    to,
    q = '',
  }: {
    evaluationId: string,
    /**
     * One person's lines.
     */
    actor?: (string | null),
    /**
     * An action, or a family of them: "mark".
     */
    action?: (string | null),
    /**
     * From this day.
     */
    from?: (string | null),
    /**
     * To this day, inclusive.
     */
    to?: (string | null),
    /**
     * Who or what it was about.
     */
    q?: string,
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/audit.csv',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'actor': actor,
        'action': action,
        'from': from,
        'to': to,
        'q': q,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Who and what the audit log can be filtered by
   * @returns Envelope_AuditOptionsOut_ Successful Response
   * @throws ApiError
   */
  public auditOptions({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_AuditOptionsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/audit/options',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Uploaded batches
   * @returns Envelope_list_BatchOut__ Successful Response
   * @throws ApiError
   */
  public listBatches({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_list_BatchOut__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/batches',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Start uploading a scanned PDF
   * @returns Envelope_NewBatchOut_ Successful Response
   * @throws ApiError
   */
  public createBatch({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: BatchIn,
  }): CancelablePromise<Envelope_NewBatchOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/batches',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Which of these PDFs this contest already has
   * Asked before a choice of files is sent; a match is skipped, not sent twice.
   *
   * A file matches one that arrived before with the same name and size. A
   * failed upload does not count, so it can be sent again; nor does one
   * whose submissions have all been removed.
   * @returns Envelope_list_AlreadyOut__ Successful Response
   * @throws ApiError
   */
  public alreadyUploaded({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: FilesIn,
  }): CancelablePromise<Envelope_list_AlreadyOut__> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/batches/already',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One batch, page by page
   * @returns Envelope_BatchDetailOut_ Successful Response
   * @throws ApiError
   */
  public getBatch({
    evaluationId,
    batchId,
  }: {
    evaluationId: string,
    batchId: string,
  }): CancelablePromise<Envelope_BatchDetailOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/batches/{batch_id}',
      path: {
        'evaluation_id': evaluationId,
        'batch_id': batchId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The PDF is in storage: read it
   * @returns Envelope_BatchOut_ Successful Response
   * @throws ApiError
   */
  public markUploaded({
    evaluationId,
    batchId,
  }: {
    evaluationId: string,
    batchId: string,
  }): CancelablePromise<Envelope_BatchOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/batches/{batch_id}/uploaded',
      path: {
        'evaluation_id': evaluationId,
        'batch_id': batchId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Confirm the AI's marks outside the check
   * @returns Envelope_BulkOut_ Successful Response
   * @throws ApiError
   */
  public bulkConfirm({
    evaluationId,
    folder,
  }: {
    evaluationId: string,
    folder?: (string | null),
  }): CancelablePromise<Envelope_BulkOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/bulk-confirm',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Entries and loose pages
   * @returns Page_TileOut_ Successful Response
   * @throws ApiError
   */
  public listEntries({
    evaluationId,
    kind,
    q,
    sort = 'newest',
    coordinator,
    page = 1,
    pageSize = 24,
  }: {
    evaluationId: string,
    /**
     * Only this kind of tile.
     */
    kind?: ('matched' | 'duplicate' | 'unknown' | 'no_code' | null),
    q?: (string | null),
    sort?: 'newest' | 'oldest' | 'name' | 'school',
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    page?: number,
    pageSize?: number,
  }): CancelablePromise<Page_TileOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/entries',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'kind': kind,
        'q': q,
        'sort': sort,
        'coordinator': coordinator,
        'page': page,
        'page_size': pageSize,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * How many of each kind
   * @returns Envelope_EntryCountsOut_ Successful Response
   * @throws ApiError
   */
  public entryCounts({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EntryCountsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/entries/counts',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Remove a submission
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public deleteEntry({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One submission
   * @returns Envelope_EntryOut_ Successful Response
   * @throws ApiError
   */
  public getEntry({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_EntryOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Accept the AI's marks
   * @returns Envelope_ReviewOut_ Successful Response
   * @throws ApiError
   */
  public acceptMarks({
    evaluationId,
    entryId,
    requestBody,
  }: {
    evaluationId: string,
    entryId: string,
    requestBody: AcceptIn,
  }): CancelablePromise<Envelope_ReviewOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/accept',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Mark one submission now
   * @returns Envelope_ScoredOut_ Successful Response
   * @throws ApiError
   */
  public evaluateEntry({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_ScoredOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/evaluate',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Flag it for the organiser
   * @returns Envelope_ReviewOut_ Successful Response
   * @throws ApiError
   */
  public flagEntry({
    evaluationId,
    entryId,
    requestBody,
  }: {
    evaluationId: string,
    entryId: string,
    requestBody: FlagIn,
  }): CancelablePromise<Envelope_ReviewOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/flag',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Keep this submission, remove the student's others
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public keepEntry({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/keep',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * A person's marks, with why
   * @returns Envelope_ReviewOut_ Successful Response
   * @throws ApiError
   */
  public saveMarks({
    evaluationId,
    entryId,
    requestBody,
  }: {
    evaluationId: string,
    entryId: string,
    requestBody: MarksIn,
  }): CancelablePromise<Envelope_ReviewOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/marks',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Mark one submission again now, strictly
   * @returns Envelope_ScoredOut_ Successful Response
   * @throws ApiError
   */
  public revaluateEntry({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_ScoredOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/entries/{entry_id}/revaluate',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * What is marked, what is not, and the quote
   * @returns Envelope_EvaluateOut_ Successful Response
   * @throws ApiError
   */
  public evaluateOverview({
    evaluationId,
    folder,
    batch = 500,
  }: {
    evaluationId: string,
    folder?: (string | null),
    batch?: number,
  }): CancelablePromise<Envelope_EvaluateOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/evaluate',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'folder': folder,
        'batch': batch,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Start a marking run
   * @returns Envelope_RunOut_ Successful Response
   * @throws ApiError
   */
  public startRun({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: StartRunIn,
  }): CancelablePromise<Envelope_RunOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/evaluate',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Find submissions and their marks
   * @returns Page_EntryScoreOut_ Successful Response
   * @throws ApiError
   */
  public listEntryScores({
    evaluationId,
    q,
    state,
    folder,
    section,
    region,
    school,
    coordinator,
    sort = 'name',
    page = 1,
    pageSize = 25,
  }: {
    evaluationId: string,
    q?: (string | null),
    state?: ('pending' | 'waiting' | 'scored' | 'stale' | 'no_paper' | 'duplicate' | null),
    folder?: (string | null),
    section?: (string | null),
    region?: (string | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    sort?: 'name' | 'name_desc' | 'marks_desc' | 'marks_asc' | 'section' | 'section_desc' | 'state' | 'state_desc',
    page?: number,
    pageSize?: number,
  }): CancelablePromise<Page_EntryScoreOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/evaluate/entries',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'q': q,
        'state': state,
        'folder': folder,
        'section': section,
        'region': region,
        'school': school,
        'coordinator': coordinator,
        'sort': sort,
        'page': page,
        'page_size': pageSize,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * What the Check a student filters can be set to
   * @returns Envelope_EntryOptionsOut_ Successful Response
   * @throws ApiError
   */
  public entryScoreOptions({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EntryOptionsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/evaluate/options',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Remove the marks, so the submissions are pending again
   * @returns Envelope_RemovedOut_ Successful Response
   * @throws ApiError
   */
  public removeMarks({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: RemoveMarksIn,
  }): CancelablePromise<Envelope_RemovedOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/evaluate/remove',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Mark these again, strictly, as a run
   * Each keeps its marks until the new ones arrive; checked ones are refused.
   * @returns Envelope_RunOut_ Successful Response
   * @throws ApiError
   */
  public revaluate({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: RevaluateIn,
  }): CancelablePromise<Envelope_RunOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/evaluate/revaluate',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Finalise a contest
   * The marks are final and the results may be published.
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public finalise({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/finalise',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The folder tree
   * @returns Envelope_list_FolderNode__ Successful Response
   * @throws ApiError
   */
  public getTree({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_list_FolderNode__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/folders',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Create a folder
   * Mostly PT-006's job, through the service rather than here.
   *
   * Kept as an endpoint because a contest sometimes grows a class the master
   * did not have, and because a tree that can only be built by an import is
   * a tree nobody can correct.
   * @returns Envelope_FolderOut_ Successful Response
   * @throws ApiError
   */
  public createFolder({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: FolderIn,
  }): CancelablePromise<Envelope_FolderOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/folders',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Delete an empty folder
   * @returns void
   * @throws ApiError
   */
  public deleteFolder({
    evaluationId,
    folderId,
  }: {
    evaluationId: string,
    folderId: string,
  }): CancelablePromise<void> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}/folders/{folder_id}',
      path: {
        'evaluation_id': evaluationId,
        'folder_id': folderId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Rename a folder
   * @returns Envelope_FolderOut_ Successful Response
   * @throws ApiError
   */
  public renameFolder({
    evaluationId,
    folderId,
    requestBody,
  }: {
    evaluationId: string,
    folderId: string,
    requestBody: FolderPatch,
  }): CancelablePromise<Envelope_FolderOut_> {
    return this.httpRequest.request({
      method: 'PATCH',
      url: '/api/evaluations/{evaluation_id}/folders/{folder_id}',
      path: {
        'evaluation_id': evaluationId,
        'folder_id': folderId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * A folder and everything under it
   * What "evaluate this state" means, listed.
   *
   * Inclusive of the folder itself, which is the half people assume and the
   * half that would be wrong to leave out.
   * @returns Envelope_list_FolderOut__ Successful Response
   * @throws ApiError
   */
  public getSubtree({
    evaluationId,
    folderId,
  }: {
    evaluationId: string,
    folderId: string,
  }): CancelablePromise<Envelope_list_FolderOut__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/folders/{folder_id}/subtree',
      path: {
        'evaluation_id': evaluationId,
        'folder_id': folderId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The rule and the counts
   * @returns Envelope_HumanCheckOut_ Successful Response
   * @throws ApiError
   */
  public humanCheckSummary({
    evaluationId,
    folder,
  }: {
    evaluationId: string,
    folder?: (string | null),
  }): CancelablePromise<Envelope_HumanCheckOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/human-check',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Accept the AI's marks on what is left, unflagged
   * @returns Envelope_BulkOut_ Successful Response
   * @throws ApiError
   */
  public acceptAll({
    evaluationId,
    folder,
  }: {
    evaluationId: string,
    folder?: (string | null),
  }): CancelablePromise<Envelope_BulkOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/human-check/accept-all',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One submission's marks and history
   * @returns Envelope_ReviewOut_ Successful Response
   * @throws ApiError
   */
  public getReview({
    evaluationId,
    entryId,
  }: {
    evaluationId: string,
    entryId: string,
  }): CancelablePromise<Envelope_ReviewOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/human-check/entries/{entry_id}',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The cards to check
   * @returns Page_CardOut_ Successful Response
   * @throws ApiError
   */
  public humanCheckQueue({
    evaluationId,
    show = 'to_check',
    why,
    q,
    sort = 'score',
    folder,
    run,
    coordinator,
    page = 1,
  }: {
    evaluationId: string,
    show?: 'to_check' | 'flagged' | 'checked' | 'all',
    why?: ('top' | 'ai_flag' | 'sample' | null),
    q?: (string | null),
    sort?: 'score' | 'name' | 'school',
    folder?: (string | null),
    run?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    page?: number,
  }): CancelablePromise<Page_CardOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/human-check/queue',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'show': show,
        'why': why,
        'q': q,
        'sort': sort,
        'folder': folder,
        'run': run,
        'coordinator': coordinator,
        'page': page,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Who gets checked
   * @returns Envelope_RuleOut_ Successful Response
   * @throws ApiError
   */
  public setHumanCheckRule({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: RuleIn,
  }): CancelablePromise<Envelope_RuleOut_> {
    return this.httpRequest.request({
      method: 'PUT',
      url: '/api/evaluations/{evaluation_id}/human-check/rule',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Download QR labels
   * A4, 24 labels a sheet. Logged as a print run.
   * @returns any Successful Response
   * @throws ApiError
   */
  public labelPdf({
    evaluationId,
    state,
    school,
    coordinator,
    _class,
    copies = 1,
    regNo,
    guides = false,
  }: {
    evaluationId: string,
    state?: (string | null),
    school?: (string | null),
    coordinator?: (string | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
    copies?: number,
    /**
     * One student's label, to reprint it.
     */
    regNo?: (string | null),
    /**
     * Outline each label, for a test print on plain paper.
     */
    guides?: boolean,
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/labels.pdf',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'state': state,
        'school': school,
        'coordinator': coordinator,
        'class': _class,
        'copies': copies,
        'reg_no': regNo,
        'guides': guides,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Label sheets printed so far
   * @returns Envelope_list_PrintRunOut__ Successful Response
   * @throws ApiError
   */
  public labelRuns({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_list_PrintRunOut__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/labels/runs',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The students a selection would print, with their codes
   * In print order: state, school, class, section, REG NO.
   * @returns Page_LabelStudentOut_ Successful Response
   * @throws ApiError
   */
  public labelStudents({
    evaluationId,
    state,
    school,
    coordinator,
    _class,
    q = '',
    page = 1,
    pageSize = 24,
  }: {
    evaluationId: string,
    state?: (string | null),
    school?: (string | null),
    coordinator?: (string | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
    /**
     * Name, REG NO or school.
     */
    q?: string,
    page?: number,
    pageSize?: number,
  }): CancelablePromise<Page_LabelStudentOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/labels/students',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'state': state,
        'school': school,
        'coordinator': coordinator,
        'class': _class,
        'q': q,
        'page': page,
        'page_size': pageSize,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * What a label selection would print
   * @returns Envelope_LabelSummaryOut_ Successful Response
   * @throws ApiError
   */
  public labelSummary({
    evaluationId,
    state,
    school,
    coordinator,
    _class,
    copies = 1,
  }: {
    evaluationId: string,
    state?: (string | null),
    school?: (string | null),
    coordinator?: (string | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
    copies?: number,
  }): CancelablePromise<Envelope_LabelSummaryOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/labels/summary',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'state': state,
        'school': school,
        'coordinator': coordinator,
        'class': _class,
        'copies': copies,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Upload the student master
   * Apply the client's master sheet, or preview what applying it would do.
   *
   * Students are matched on REG NO. New ones are added and changed ones
   * updated; a student left out of the file is kept, and counted in
   * `not_in_file`. State, school, class and section folders are created as
   * the rows need them.
   * @returns Envelope_MasterReportOut_ Successful Response
   * @throws ApiError
   */
  public uploadMaster({
    evaluationId,
    formData,
    sheet,
    dryRun = false,
  }: {
    evaluationId: string,
    formData: Body_upload_master,
    /**
     * Which sheet to read. Defaults to the one named for the module.
     */
    sheet?: (string | null),
    /**
     * Validate and report without writing anything.
     */
    dryRun?: boolean,
  }): CancelablePromise<Envelope_MasterReportOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/master',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'sheet': sheet,
        'dry_run': dryRun,
      },
      formData: formData,
      mediaType: 'multipart/form-data',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The contest's Overview
   * @returns Envelope_DashboardOut_ Successful Response
   * @throws ApiError
   */
  public contestOverview({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_DashboardOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/overview',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Unpin a contest
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public unpin({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}/pin',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Pin a contest
   * A shortcut for this reader only. Pinning changes nothing for anybody else.
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public pin({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'PUT',
      url: '/api/evaluations/{evaluation_id}/pin',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Who has sent sheets
   * @returns Envelope_ReconcileOut_ Successful Response
   * @throws ApiError
   */
  public reconcileSummary({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_ReconcileOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/reconcile',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Reopen a contest
   * Back to open, from finalised or from archived.
   * @returns Envelope_EvaluationOut_ Successful Response
   * @throws ApiError
   */
  public reopen({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_EvaluationOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/reopen',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The merged report
   * @returns Envelope_ReportOut_ Successful Response
   * @throws ApiError
   */
  public getReport({
    evaluationId,
    sort = 'rank',
    dir = 'asc',
    page = 1,
    state,
    _class,
    school,
    coordinator,
    status,
    flag,
    q,
    topN,
    topScope = 'class',
    folder,
  }: {
    evaluationId: string,
    sort?: 'rank' | 'name' | 'school' | 'class' | 'paper' | 'final' | 'ai' | 'change' | 'flags' | 'checked_by' | 'status',
    dir?: 'asc' | 'desc',
    page?: number,
    state?: (string | null),
    _class?: (number | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    status?: ('changed' | 'accepted' | 'confirmed' | 'flagged' | 'ai_only' | null),
    flag?: (string | null),
    q?: (string | null),
    topN?: (number | null),
    topScope?: 'class' | 'state' | 'school' | 'overall',
    folder?: (string | null),
  }): CancelablePromise<Envelope_ReportOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/report',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'sort': sort,
        'dir': dir,
        'page': page,
        'state': state,
        'class': _class,
        'school': school,
        'coordinator': coordinator,
        'status': status,
        'flag': flag,
        'q': q,
        'top_n': topN,
        'top_scope': topScope,
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The merged report as a PDF, as filtered
   * @returns any Successful Response
   * @throws ApiError
   */
  public reportAsPdf({
    evaluationId,
    state,
    _class,
    school,
    coordinator,
    status,
    flag,
    q,
    topN,
    topScope = 'class',
    folder,
  }: {
    evaluationId: string,
    state?: (string | null),
    _class?: (number | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    status?: ('changed' | 'accepted' | 'confirmed' | 'flagged' | 'ai_only' | null),
    flag?: (string | null),
    q?: (string | null),
    topN?: (number | null),
    topScope?: 'class' | 'state' | 'school' | 'overall',
    folder?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/report.pdf',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'state': state,
        'class': _class,
        'school': school,
        'coordinator': coordinator,
        'status': status,
        'flag': flag,
        'q': q,
        'top_n': topN,
        'top_scope': topScope,
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The merged report as Excel, as filtered
   * @returns any Successful Response
   * @throws ApiError
   */
  public reportXlsx({
    evaluationId,
    state,
    _class,
    school,
    coordinator,
    status,
    flag,
    q,
    topN,
    topScope = 'class',
    folder,
  }: {
    evaluationId: string,
    state?: (string | null),
    _class?: (number | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    status?: ('changed' | 'accepted' | 'confirmed' | 'flagged' | 'ai_only' | null),
    flag?: (string | null),
    q?: (string | null),
    topN?: (number | null),
    topScope?: 'class' | 'state' | 'school' | 'overall',
    folder?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/report.xlsx',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'state': state,
        'class': _class,
        'school': school,
        'coordinator': coordinator,
        'status': status,
        'flag': flag,
        'q': q,
        'top_n': topN,
        'top_scope': topScope,
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One paper's ranked results
   * @returns Envelope_ResultsOut_ Successful Response
   * @throws ApiError
   */
  public getResults({
    evaluationId,
    paper,
    rankBy = 'class',
    folder,
    q,
    _class,
    coordinator,
    sort = 'rank',
    dir = 'asc',
    page = 1,
  }: {
    evaluationId: string,
    paper?: (string | null),
    rankBy?: 'class' | 'state' | 'overall',
    folder?: (string | null),
    q?: (string | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    /**
     * rank, student, class, total, ai, status, or mark:<criterion key>.
     */
    sort?: string,
    dir?: 'asc' | 'desc',
    page?: number,
  }): CancelablePromise<Envelope_ResultsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/results',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'paper': paper,
        'rank_by': rankBy,
        'folder': folder,
        'q': q,
        'class': _class,
        'coordinator': coordinator,
        'sort': sort,
        'dir': dir,
        'page': page,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Every paper's results as Excel
   * @returns any Successful Response
   * @throws ApiError
   */
  public resultsXlsx({
    evaluationId,
    rankBy = 'class',
    folder,
  }: {
    evaluationId: string,
    rankBy?: 'class' | 'state' | 'overall',
    folder?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/results.xlsx',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'rank_by': rankBy,
        'folder': folder,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One student's result as a PDF
   * @returns any Successful Response
   * @throws ApiError
   */
  public resultAsPdf({
    evaluationId,
    entryId,
    rankBy = 'class',
  }: {
    evaluationId: string,
    entryId: string,
    rankBy?: 'class' | 'state' | 'overall',
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/results/{entry_id}/pdf',
      path: {
        'evaluation_id': evaluationId,
        'entry_id': entryId,
      },
      query: {
        'rank_by': rankBy,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The contest's papers and rubrics
   * @returns Envelope_RubricsOut_ Successful Response
   * @throws ApiError
   */
  public listRubrics({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_RubricsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/rubrics',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Add a question paper
   * @returns Envelope_PaperOut_ Successful Response
   * @throws ApiError
   */
  public createRubric({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: PaperIn,
  }): CancelablePromise<Envelope_PaperOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/rubrics',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Load the standard papers
   * @returns Envelope_RubricsOut_ Successful Response
   * @throws ApiError
   */
  public loadStandardRubrics({
    evaluationId,
  }: {
    evaluationId: string,
  }): CancelablePromise<Envelope_RubricsOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/rubrics/standard',
      path: {
        'evaluation_id': evaluationId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Remove a question paper
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public deleteRubric({
    evaluationId,
    rubricId,
  }: {
    evaluationId: string,
    rubricId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}/rubrics/{rubric_id}',
      path: {
        'evaluation_id': evaluationId,
        'rubric_id': rubricId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Save a question paper
   * @returns Envelope_PaperSavedOut_ Successful Response
   * @throws ApiError
   */
  public updateRubric({
    evaluationId,
    rubricId,
    requestBody,
  }: {
    evaluationId: string,
    rubricId: string,
    requestBody: PaperIn,
  }): CancelablePromise<Envelope_PaperSavedOut_> {
    return this.httpRequest.request({
      method: 'PUT',
      url: '/api/evaluations/{evaluation_id}/rubrics/{rubric_id}',
      path: {
        'evaluation_id': evaluationId,
        'rubric_id': rubricId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * A paper's rubric versions, newest first
   * @returns Envelope_list_VersionOut__ Successful Response
   * @throws ApiError
   */
  public listRubricVersions({
    evaluationId,
    rubricId,
  }: {
    evaluationId: string,
    rubricId: string,
  }): CancelablePromise<Envelope_list_VersionOut__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/rubrics/{rubric_id}/versions',
      path: {
        'evaluation_id': evaluationId,
        'rubric_id': rubricId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * A run's progress
   * @returns Envelope_RunOut_ Successful Response
   * @throws ApiError
   */
  public getRun({
    evaluationId,
    runId,
  }: {
    evaluationId: string,
    runId: string,
  }): CancelablePromise<Envelope_RunOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/runs/{run_id}',
      path: {
        'evaluation_id': evaluationId,
        'run_id': runId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Stop a run
   * @returns Envelope_RunOut_ Successful Response
   * @throws ApiError
   */
  public stopRun({
    evaluationId,
    runId,
  }: {
    evaluationId: string,
    runId: string,
  }): CancelablePromise<Envelope_RunOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/runs/{run_id}/stop',
      path: {
        'evaluation_id': evaluationId,
        'run_id': runId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Throw away a loose page
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public deleteSheet({
    evaluationId,
    sheetId,
  }: {
    evaluationId: string,
    sheetId: string,
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/evaluations/{evaluation_id}/sheets/{sheet_id}',
      path: {
        'evaluation_id': evaluationId,
        'sheet_id': sheetId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One page
   * @returns Envelope_SheetDetailOut_ Successful Response
   * @throws ApiError
   */
  public getSheet({
    evaluationId,
    sheetId,
  }: {
    evaluationId: string,
    sheetId: string,
  }): CancelablePromise<Envelope_SheetDetailOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/sheets/{sheet_id}',
      path: {
        'evaluation_id': evaluationId,
        'sheet_id': sheetId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Give a loose page to a student
   * @returns Envelope_AssignedOut_ Successful Response
   * @throws ApiError
   */
  public assignSheet({
    evaluationId,
    sheetId,
    requestBody,
  }: {
    evaluationId: string,
    sheetId: string,
    requestBody: AssignIn,
  }): CancelablePromise<Envelope_AssignedOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/sheets/{sheet_id}/assign',
      path: {
        'evaluation_id': evaluationId,
        'sheet_id': sheetId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The student master
   * @returns Page_StudentRowOut_ Successful Response
   * @throws ApiError
   */
  public listStudents({
    evaluationId,
    sort = 'name',
    dir = 'asc',
    page = 1,
    pageSize = 50,
    q,
    state,
    school,
    coordinator,
    status,
    _class,
  }: {
    evaluationId: string,
    sort?: 'name' | 'reg_no' | 'school' | 'class' | 'coordinator' | 'sheet',
    dir?: 'asc' | 'desc',
    page?: number,
    pageSize?: number,
    q?: (string | null),
    state?: (string | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    status?: ('received' | 'missing' | 'duplicate' | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
  }): CancelablePromise<Page_StudentRowOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/students',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'sort': sort,
        'dir': dir,
        'page': page,
        'page_size': pageSize,
        'q': q,
        'state': state,
        'school': school,
        'coordinator': coordinator,
        'status': status,
        'class': _class,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * The student master as CSV
   * @returns any Successful Response
   * @throws ApiError
   */
  public studentsCsv({
    evaluationId,
    q,
    state,
    school,
    coordinator,
    status,
    _class,
  }: {
    evaluationId: string,
    q?: (string | null),
    state?: (string | null),
    school?: (string | null),
    /**
     * Empty for students with no coordinator.
     */
    coordinator?: (string | null),
    status?: ('received' | 'missing' | 'duplicate' | null),
    /**
     * 10 is Class X, -2 is LKG.
     */
    _class?: (number | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/evaluations/{evaluation_id}/students.csv',
      path: {
        'evaluation_id': evaluationId,
      },
      query: {
        'q': q,
        'state': state,
        'school': school,
        'coordinator': coordinator,
        'status': status,
        'class': _class,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Remove students from the master
   * Take students out of this contest: all of the ids, or none of them.
   *
   * 409 if any of them has sheets already, saying how many -- remove those
   * submissions first. 404 if any id is not a student of this contest. 409
   * as well if the contest is finalised or archived, as for the master.
   * A POST rather than a DELETE because it carries a body, which a DELETE
   * may not reliably do.
   * @returns Envelope_StudentsRemovedOut_ Successful Response
   * @throws ApiError
   */
  public removeStudents({
    evaluationId,
    requestBody,
  }: {
    evaluationId: string,
    requestBody: RemoveStudentsIn,
  }): CancelablePromise<Envelope_StudentsRemovedOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/students/remove',
      path: {
        'evaluation_id': evaluationId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Upload one student's sheets
   * A late sheet, a phone photo, a re-scan, sent from the student's row.
   *
   * The QR is read as intake reads it. If it names someone else, or no page
   * carries this student's label, nothing is saved and `warning` says what
   * was read; `override=true` assigns it anyway.
   * @returns Envelope_StudentUploadOut_ Successful Response
   * @throws ApiError
   */
  public uploadStudentSheets({
    evaluationId,
    studentId,
    formData,
    override = false,
  }: {
    evaluationId: string,
    studentId: string,
    formData: Body_upload_student_sheets,
    /**
     * Assign it to this student even though the label disagrees.
     */
    override?: boolean,
  }): CancelablePromise<Envelope_StudentUploadOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/evaluations/{evaluation_id}/students/{student_id}/sheets',
      path: {
        'evaluation_id': evaluationId,
        'student_id': studentId,
      },
      query: {
        'override': override,
      },
      formData: formData,
      mediaType: 'multipart/form-data',
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
