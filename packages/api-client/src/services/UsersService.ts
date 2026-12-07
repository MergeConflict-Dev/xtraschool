/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Envelope_AuditOptionsOut_ } from '../models/Envelope_AuditOptionsOut_';
import type { Envelope_DeviceDetail_ } from '../models/Envelope_DeviceDetail_';
import type { Envelope_list_DeviceDetail__ } from '../models/Envelope_list_DeviceDetail__';
import type { Envelope_UserDetail_ } from '../models/Envelope_UserDetail_';
import type { GrantsIn } from '../models/GrantsIn';
import type { Page_AuditLineOut_ } from '../models/Page_AuditLineOut_';
import type { Page_UserDetail_ } from '../models/Page_UserDetail_';
import type { Role } from '../models/Role';
import type { UserIn } from '../models/UserIn';
import type { UserPatch } from '../models/UserPatch';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class UsersService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * What was done to users, roles and the word bank
   * @returns Page_AuditLineOut_ Successful Response
   * @throws ApiError
   */
  public platformAuditLines({
    page = 1,
    pageSize = 50,
    actor,
    action,
    from,
    to,
    q = '',
  }: {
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
      url: '/api/audit',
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
   * The platform's audit log as CSV
   * @returns any Successful Response
   * @throws ApiError
   */
  public platformAuditCsv({
    actor,
    action,
    from,
    to,
    q = '',
  }: {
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
      url: '/api/audit.csv',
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
   * Who and what the platform's audit log can be filtered by
   * @returns Envelope_AuditOptionsOut_ Successful Response
   * @throws ApiError
   */
  public platformAuditOptions(): CancelablePromise<Envelope_AuditOptionsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/audit/options',
    });
  }
  /**
   * List users
   * Cursor-paged by default; numbered when `page` is given.
   *
   * Numbered for PT-002, which is the admin table 3.2 makes the exception
   * for: an administrator hunting for one person jumps to a page rather than
   * walking to it. `page` wins over `cursor` rather than erroring, as it does
   * for words -- the two cannot both be honoured and a client that sent both
   * has already decided.
   * @returns Page_UserDetail_ Successful Response
   * @throws ApiError
   */
  public listUsers({
    q,
    role,
    isActive,
    page,
    pageSize = 20,
    limit = 25,
    cursor,
    sort,
    includeTotal = false,
  }: {
    /**
     * Part of a name or an address.
     */
    q?: (string | null),
    /**
     * Only users holding this role.
     */
    role?: (Role | null),
    /**
     * Disabled accounts are included by default.
     */
    isActive?: (boolean | null),
    /**
     * Numbered pages instead of a cursor, for the portal's users table. Section 3.2 allows this for admin tables; past the row ceiling in api/pagination.py it is a 422. Ignores ?cursor=.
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
  }): CancelablePromise<Page_UserDetail_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/users',
      query: {
        'q': q,
        'role': role,
        'is_active': isActive,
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
   * Create a user
   * Creates the account and emails an invitation to choose a password.
   *
   * No password is set or returned. One an administrator invents is one two
   * people know, and it never gets rotated.
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public createUser({
    requestBody,
  }: {
    requestBody: UserIn,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/users',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Remove a user
   * Soft. The row stays so audit lines can still name the person.
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public deleteUser({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'DELETE',
      url: '/api/users/{user_id}',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * One user
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public getUser({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/users/{user_id}',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Edit a user
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public updateUser({
    userId,
    requestBody,
  }: {
    userId: string,
    requestBody: UserPatch,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'PATCH',
      url: '/api/users/{user_id}',
      path: {
        'user_id': userId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * An examiner's devices
   * Name, operating system and when it was last used.
   *
   * Revoked devices are included. An organiser working out which laptop went
   * missing needs to see the one they revoked last week as well as the live
   * ones, and a list that hid it would look like the revoke had deleted it.
   * @returns Envelope_list_DeviceDetail__ Successful Response
   * @throws ApiError
   */
  public listDevices({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_list_DeviceDetail__> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/users/{user_id}/devices',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Revoke a device
   * Signs that laptop out, now.
   *
   * The tokens are rows rather than signed blobs (security/tokens.py), so
   * this takes effect on the device's next request instead of whenever an
   * access token would have expired. That difference is the whole reason
   * this feature can be promised to somebody whose laptop has been stolen.
   *
   * The examiner can sign in again on the same machine with a fresh emailed
   * code: they have proved they hold the mailbox, and the organiser revoked
   * a session rather than the person.
   * @returns Envelope_DeviceDetail_ Successful Response
   * @throws ApiError
   */
  public revokeDevice({
    userId,
    deviceId,
  }: {
    userId: string,
    deviceId: string,
  }): CancelablePromise<Envelope_DeviceDetail_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/users/{user_id}/devices/{device_id}/revoke',
      path: {
        'user_id': userId,
        'device_id': deviceId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Disable a user
   * Ends their sessions as well as refusing the next sign-in.
   *
   * `resolve_session` checks `is_active` on every request and revokes the
   * session when it is false, so this takes effect immediately rather than
   * whenever the cookie happens to expire.
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public disableUser({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/users/{user_id}/disable',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Enable a user
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public enableUser({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/users/{user_id}/enable',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * A user's grants
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public getGrants({
    userId,
  }: {
    userId: string,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/users/{user_id}/grants',
      path: {
        'user_id': userId,
      },
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Replace a user's grants
   * The whole set, not a diff.
   *
   * A PUT that took a partial list would make "remove this role" and "leave
   * the others alone" the same request, which is how a privilege survives
   * being taken away.
   * @returns Envelope_UserDetail_ Successful Response
   * @throws ApiError
   */
  public putGrants({
    userId,
    requestBody,
  }: {
    userId: string,
    requestBody: GrantsIn,
  }): CancelablePromise<Envelope_UserDetail_> {
    return this.httpRequest.request({
      method: 'PUT',
      url: '/api/users/{user_id}/grants',
      path: {
        'user_id': userId,
      },
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
