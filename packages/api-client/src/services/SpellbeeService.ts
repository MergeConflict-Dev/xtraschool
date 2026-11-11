/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Body_import_words } from '../models/Body_import_words';
import type { Envelope_ImportReportOut_ } from '../models/Envelope_ImportReportOut_';
import type { Envelope_WordOut_ } from '../models/Envelope_WordOut_';
import type { Page_WordOut_ } from '../models/Page_WordOut_';
import type { Scope } from '../models/Scope';
import type { WordIn } from '../models/WordIn';
import type { WordPatch } from '../models/WordPatch';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class SpellbeeService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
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
    /**
     * Words an examiner running this contest would draw. 'national' includes words marked 'both'.
     */
    scope?: (Scope | null),
    /**
     * Only words edited at or after this time.
     */
    updatedSince?: (string | null),
    /**
     * Numbered pages instead of a cursor, for the portal's word table. Section 3.2 allows this for admin tables under 10k rows; above that it is a 422. Ignores ?cursor=.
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
    scope,
    updatedSince,
  }: {
    q?: (string | null),
    level?: (number | null),
    scope?: (Scope | null),
    updatedSince?: (string | null),
  }): CancelablePromise<any> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/words/export',
      query: {
        'q': q,
        'level': level,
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
