/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Envelope_SearchOut_ } from '../models/Envelope_SearchOut_';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class SearchService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * Search everything you may see
   * Contests, students, schools and words matching `q`, a few of each.
   *
   * Anyone signed in may ask; what comes back is scoped to their grants.
   * Fewer than two characters is an empty answer rather than an error, so
   * the box can call this as somebody types.
   * @returns Envelope_SearchOut_ Successful Response
   * @throws ApiError
   */
  public search({
    q = '',
  }: {
    q?: string,
  }): CancelablePromise<Envelope_SearchOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/search',
      query: {
        'q': q,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
