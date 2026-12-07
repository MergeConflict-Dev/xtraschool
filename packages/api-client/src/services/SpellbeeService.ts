/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Body_import_words } from '../models/Body_import_words';
import type { Envelope_Acknowledged_ } from '../models/Envelope_Acknowledged_';
import type { Envelope_AudioProgressOut_ } from '../models/Envelope_AudioProgressOut_';
import type { Envelope_ExamSessionDetailOut_ } from '../models/Envelope_ExamSessionDetailOut_';
import type { Envelope_ImportReportOut_ } from '../models/Envelope_ImportReportOut_';
import type { Envelope_MeOut_ } from '../models/Envelope_MeOut_';
import type { Envelope_RefreshOut_ } from '../models/Envelope_RefreshOut_';
import type { Envelope_RequestCodeOut_ } from '../models/Envelope_RequestCodeOut_';
import type { Envelope_SessionOut_ } from '../models/Envelope_SessionOut_';
import type { Envelope_SessionUploadOut_ } from '../models/Envelope_SessionUploadOut_';
import type { Envelope_SpellBeeSettingsOut_ } from '../models/Envelope_SpellBeeSettingsOut_';
import type { Envelope_SyncDeltaOut_ } from '../models/Envelope_SyncDeltaOut_';
import type { Envelope_SyncStatusOut_ } from '../models/Envelope_SyncStatusOut_';
import type { Envelope_WordCountsOut_ } from '../models/Envelope_WordCountsOut_';
import type { Envelope_WordOut_ } from '../models/Envelope_WordOut_';
import type { Page_ExamSessionOut_ } from '../models/Page_ExamSessionOut_';
import type { Page_WordOut_ } from '../models/Page_WordOut_';
import type { RefreshIn } from '../models/RefreshIn';
import type { RequestCodeIn } from '../models/RequestCodeIn';
import type { Scope } from '../models/Scope';
import type { SessionUploadIn } from '../models/SessionUploadIn';
import type { SignOutIn } from '../models/SignOutIn';
import type { VerifyCodeIn } from '../models/VerifyCodeIn';
import type { WordIn } from '../models/WordIn';
import type { WordPatch } from '../models/WordPatch';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class SpellbeeService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * The signed-in examiner
   * Not `me`: that name belongs to the portal's /auth/me.
   *
   * Handler names are operation ids (SH-018), so two called `me` would
   * collapse into one method in the generated client and silently lose the
   * other. `dump_openapi.py` refuses the collision rather than letting it
   * through.
   * @returns Envelope_MeOut_ Successful Response
   * @throws ApiError
   */
  public currentExaminer({
    authorization,
  }: {
    authorization?: (string | null),
  }): CancelablePromise<Envelope_MeOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/auth/examiner/me',
      headers: {
        'authorization': authorization,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Email a sign-in code
   * 202 for every outcome. See RequestCodeOut.
   * @returns Envelope_RequestCodeOut_ Successful Response
   * @throws ApiError
   */
  public requestCode({
    requestBody,
  }: {
    requestBody: RequestCodeIn,
  }): CancelablePromise<Envelope_RequestCodeOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/examiner/otp/request',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Exchange a code for tokens
   * @returns Envelope_SessionOut_ Successful Response
   * @throws ApiError
   */
  public verifyCode({
    requestBody,
  }: {
    requestBody: VerifyCodeIn,
  }): CancelablePromise<Envelope_SessionOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/examiner/otp/verify',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Rotate the tokens
   * Every refresh kills the token presented.
   *
   * Presenting a dead one means two copies are in play, so the whole family
   * is revoked and the answer is 401 `invalid_token` — which the client
   * treats as a hard sign-out.
   * @returns Envelope_RefreshOut_ Successful Response
   * @throws ApiError
   */
  public refresh({
    requestBody,
  }: {
    requestBody: RefreshIn,
  }): CancelablePromise<Envelope_RefreshOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/examiner/refresh',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Sign out
   * @returns Envelope_Acknowledged_ Successful Response
   * @throws ApiError
   */
  public signOut({
    requestBody,
    authorization,
  }: {
    requestBody: SignOutIn,
    authorization?: (string | null),
  }): CancelablePromise<Envelope_Acknowledged_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/examiner/signout',
      headers: {
        'authorization': authorization,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * List Spell Bee sessions
   * Newest first by default.
   *
   * Cursor-paged unless `page` is given, matching the word list: the portal's
   * tables carry a numbered pager that a cursor cannot drive, while anything
   * walking the whole report wants cursors.
   * @returns Page_ExamSessionOut_ Successful Response
   * @throws ApiError
   */
  public listSessions({
    page,
    pageSize = 20,
    limit = 25,
    cursor,
    sort,
    includeTotal = false,
    q,
    examinerId,
    scope,
    startedLevel,
    after,
    before,
  }: {
    /**
     * Numbered pages instead of a cursor. Ignores ?cursor=.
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
    /**
     * Substring of the examiner's name or email.
     */
    q?: (string | null),
    examinerId?: (string | null),
    scope?: ('national' | 'state' | 'both' | null),
    startedLevel?: (number | null),
    /**
     * Sessions that started at or after this time.
     */
    after?: (string | null),
    /**
     * Sessions that started strictly before this time.
     */
    before?: (string | null),
  }): CancelablePromise<Page_ExamSessionOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/exam-sessions',
      query: {
        'page': page,
        'page_size': pageSize,
        'limit': limit,
        'cursor': cursor,
        'sort': sort,
        'include_total': includeTotal,
        'q': q,
        'examiner_id': examinerId,
        'scope': scope,
        'started_level': startedLevel,
        'after': after,
        'before': before,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Export the sessions report
   * Exactly the filters the screen is showing, as a spreadsheet.
   *
   * Declared before `/{session_id}` deliberately: FastAPI matches routes in
   * declaration order, and the other way round "export" is read as a session
   * id and fails UUID parsing with a 422 nobody can explain.
   * @returns any Successful Response
   * @throws ApiError
   */
  public exportSessions({
    includeWords = false,
    q,
    examinerId,
    scope,
    startedLevel,
    after,
    before,
  }: {
    /**
     * Add a second sheet with every word asked. Many more rows, so the ceiling is lower when it is on.
     */
    includeWords?: boolean,
    /**
     * Substring of the examiner's name or email.
     */
    q?: (string | null),
    examinerId?: (string | null),
    scope?: ('national' | 'state' | 'both' | null),
    startedLevel?: (number | null),
    /**
     * Sessions that started at or after this time.
     */
    after?: (string | null),
    /**
     * Sessions that started strictly before this time.
     */
    before?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/exam-sessions/export',
      query: {
        'include_words': includeWords,
        'q': q,
        'examiner_id': examinerId,
        'scope': scope,
        'started_level': startedLevel,
        'after': after,
        'before': before,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One session and the words it asked
   * The transcript. 404 if the id names nothing.
   *
   * The words come back in `seq` order, which is the laptop's own numbering
   * and the only ordering that means anything: `asked_at` comes from a
   * machine that may have been offline for hours and whose clock nobody
   * checked.
   * @returns Envelope_ExamSessionDetailOut_ Successful Response
   * @throws ApiError
   */
  public getSession({
    sessionId,
  }: {
    sessionId: string,
  }): CancelablePromise<Envelope_ExamSessionDetailOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/exam-sessions/{session_id}',
      path: {
        'session_id': sessionId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Upload Session
   * Record a finished session. Safe to retry.
   *
   * 200 rather than 201 on both paths: the client cannot act on the
   * difference, and `created` already carries it.
   * @returns Envelope_SessionUploadOut_ Successful Response
   * @throws ApiError
   */
  public uploadSession({
    requestBody,
    authorization,
  }: {
    requestBody: SessionUploadIn,
    authorization?: (string | null),
  }): CancelablePromise<Envelope_SessionUploadOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/examiner/sessions',
      headers: {
        'authorization': authorization,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * What this installation lets an examiner run
   * The same row the portal's Configure panel writes.
   *
   * Bearer, not the session cookie: this is called from a laptop in a
   * school hall, before the setup screen and before every next student.
   * Holding a valid examiner token is the whole check -- there is no
   * per-installation scoping to apply, and refusing a signed-in examiner
   * the list of contests they may run would leave them a screen with no
   * buttons and no explanation.
   * @returns Envelope_SpellBeeSettingsOut_ Successful Response
   * @throws ApiError
   */
  public getExaminerSettings({
    authorization,
  }: {
    authorization?: (string | null),
  }): CancelablePromise<Envelope_SpellBeeSettingsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/examiner/settings',
      headers: {
        'authorization': authorization,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Sync Delta
   * Everything that changed after `since`, oldest first.
   * @returns Envelope_SyncDeltaOut_ Successful Response
   * @throws ApiError
   */
  public syncDelta({
    since,
    limit = 500,
    authorization,
  }: {
    since?: number,
    limit?: number,
    authorization?: (string | null),
  }): CancelablePromise<Envelope_SyncDeltaOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/examiner/sync',
      headers: {
        'authorization': authorization,
      },
      query: {
        'since': since,
        'limit': limit,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Sync Status
   * Is anything waiting? Polled every 60 seconds on every machine.
   * @returns Envelope_SyncStatusOut_ Successful Response
   * @throws ApiError
   */
  public syncStatus({
    since,
    authorization,
  }: {
    since?: number,
    authorization?: (string | null),
  }): CancelablePromise<Envelope_SyncStatusOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/examiner/sync/status',
      headers: {
        'authorization': authorization,
      },
      query: {
        'since': since,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * List words
   * Cursor-paged by default; numbered when `page` is given.
   *
   * The examiner syncs with cursors, which is the right algorithm for walking
   * a whole list that is being written to. The portal's table needs to jump
   * to page 7, which a cursor cannot express, so it asks for numbers instead.
   * `page` wins over `cursor` rather than erroring, because the two cannot
   * both be honoured and a client that sent both has already decided.
   * @returns Page_WordOut_ Successful Response
   * @throws ApiError
   */
  public listWords({
    q,
    level,
    classNumber,
    scope,
    updatedSince,
    page,
    pageSize = 20,
    limit = 25,
    cursor,
    sort,
    includeTotal = false,
  }: {
    /**
     * Substring of the word or its meaning.
     */
    q?: (string | null),
    level?: (number | null),
    classNumber?: (number | null),
    /**
     * Words an examiner running this contest would draw.
     */
    scope?: (Scope | null),
    /**
     * Only words edited at or after this time.
     */
    updatedSince?: (string | null),
    /**
     * Numbered pages instead of a cursor, for the portal's word table. Allowed for admin tables up to OFFSET_ROW_CEILING rows; above that it is a 422. Ignores ?cursor=.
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
  }): CancelablePromise<Page_WordOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words',
      query: {
        'q': q,
        'level': level,
        'class_number': classNumber,
        'scope': scope,
        'updated_since': updatedSince,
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
   * Add a word
   * @returns Envelope_WordOut_ Successful Response
   * @throws ApiError
   */
  public createWord({
    requestBody,
  }: {
    requestBody: WordIn,
  }): CancelablePromise<Envelope_WordOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/words',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * How much of the list has been spoken
   * Two numbers, polled by the portal while generation is in flight.
   *
   * Deliberately cheap. This is the one endpoint here that something asks
   * again every few seconds, so it is a single aggregate over an indexed
   * predicate and it does not reuse `/stats`, whose second query lists the
   * distinct classes for the filter bar -- work nobody polling for
   * progress has any use for.
   *
   * Declared before /{word_id} for the reason /stats spells out: FastAPI
   * matches in declaration order, and after it this would be shadowed by
   * the UUID path and fail as a 422 about an invalid UUID.
   * @returns Envelope_AudioProgressOut_ Successful Response
   * @throws ApiError
   */
  public audioProgress(): CancelablePromise<Envelope_AudioProgressOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/audio',
    });
  }
  /**
   * Export the word list
   * Exactly the filters the list screen is showing, as a spreadsheet.
   *
   * Same parameters as `GET /words` and the same shape the importer reads,
   * so an export can be edited and sent straight back. A prettier
   * export-only layout would be a file nobody can re-import, which for a
   * list that lives in Excel loses the point.
   * @returns any Successful Response
   * @throws ApiError
   */
  public exportWords({
    q,
    level,
    classNumber,
    scope,
    updatedSince,
  }: {
    q?: (string | null),
    level?: (number | null),
    classNumber?: (number | null),
    scope?: (Scope | null),
    updatedSince?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/export',
      query: {
        'q': q,
        'level': level,
        'class_number': classNumber,
        'scope': scope,
        'updated_since': updatedSince,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Import words from a spreadsheet
   * Apply a spreadsheet, or preview what applying it would do.
   *
   * `dry_run=true` runs every step except the commit, so the preview comes
   * from the code that does the work rather than a second implementation of
   * the same rules that can drift from it.
   *
   * Words are matched by spelling. A word missing from the file is **not**
   * withdrawn: an import that deletes by omission turns a partial
   * spreadsheet into a catastrophe, and somebody will one day import a file
   * containing only the twelve words they just wrote.
   * @returns Envelope_ImportReportOut_ Successful Response
   * @throws ApiError
   */
  public importWords({
    formData,
    dryRun = false,
  }: {
    formData: Body_import_words,
    /**
     * Validate and report without writing anything.
     */
    dryRun?: boolean,
  }): CancelablePromise<Envelope_ImportReportOut_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/words/import',
      query: {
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
   * Counts for the current filters
   * The same filters the list takes, answered as four numbers.
   *
   * Separate from the list rather than folded into its `meta`, because the
   * list is paginated and these are not: they describe the whole match, and
   * a page of 25 cannot be asked how many classes the filter spans.
   *
   * Declared before /{word_id}: FastAPI matches in declaration order, and a
   * route added after it is shadowed by the UUID path -- which fails as a
   * 422 about an invalid UUID rather than anything that points at the cause.
   * @returns Envelope_WordCountsOut_ Successful Response
   * @throws ApiError
   */
  public wordStats({
    q,
    level,
    classNumber,
    scope,
    updatedSince,
  }: {
    q?: (string | null),
    level?: (number | null),
    classNumber?: (number | null),
    scope?: (Scope | null),
    updatedSince?: (string | null),
  }): CancelablePromise<Envelope_WordCountsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/stats',
      query: {
        'q': q,
        'level': level,
        'class_number': classNumber,
        'scope': scope,
        'updated_since': updatedSince,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Download an import template
   * An empty sheet with the headers and two example rows.
   *
   * Served ahead of /{word_id} in this file on purpose: FastAPI matches in
   * declaration order, and a route added after it would be shadowed by the
   * UUID path -- which fails as a 422 about an invalid UUID rather than as
   * anything that points at the real problem.
   * @returns any Successful Response
   * @throws ApiError
   */
  public wordTemplate(): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/template',
    });
  }
  /**
   * Withdraw a word
   * Soft. The row stays, so a session that already asked it still resolves.
   *
   * Returns the withdrawn row rather than 204, because its `version` is what
   * tells the caller which sync will carry the withdrawal.
   * @returns Envelope_WordOut_ Successful Response
   * @throws ApiError
   */
  public deleteWord({
    wordId,
  }: {
    wordId: string,
  }): CancelablePromise<Envelope_WordOut_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/words/{word_id}',
      path: {
        'word_id': wordId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One word
   * @returns Envelope_WordOut_ Successful Response
   * @throws ApiError
   */
  public getWord({
    wordId,
  }: {
    wordId: string,
  }): CancelablePromise<Envelope_WordOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/{word_id}',
      path: {
        'word_id': wordId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Edit a word
   * @returns Envelope_WordOut_ Successful Response
   * @throws ApiError
   */
  public updateWord({
    wordId,
    requestBody,
  }: {
    wordId: string,
    requestBody: WordPatch,
  }): CancelablePromise<Envelope_WordOut_> {
    return this.httpRequest.request({
      method: 'PATCH',
      url: '/api/words/{word_id}',
      path: {
        'word_id': wordId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
