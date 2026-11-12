/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Envelope_SignedIn_ } from '../models/Envelope_SignedIn_';
import type { Envelope_UserOut_ } from '../models/Envelope_UserOut_';
import type { extraschool_api__api__envelope__Envelope_Acknowledged___1 } from '../models/extraschool_api__api__envelope__Envelope_Acknowledged___1';
import type { LoginIn } from '../models/LoginIn';
import type { PasswordChangeIn } from '../models/PasswordChangeIn';
import type { ResetConfirmIn } from '../models/ResetConfirmIn';
import type { ResetRequestIn } from '../models/ResetRequestIn';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class AuthService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * Sign in
   * @returns Envelope_SignedIn_ Successful Response
   * @throws ApiError
   */
  public login({
    requestBody,
  }: {
    requestBody: LoginIn,
  }): CancelablePromise<Envelope_SignedIn_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/login',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Sign out
   * @returns extraschool_api__api__envelope__Envelope_Acknowledged___1 Successful Response
   * @throws ApiError
   */
  public logout(): CancelablePromise<extraschool_api__api__envelope__Envelope_Acknowledged___1> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/logout',
    });
  }
  /**
   * The signed-in user
   * Deliberately IdentityDep, not CurrentUserDep.
   *
   * Someone who owes a password change still needs to be told who they are
   * and that they owe one -- refusing this endpoint would leave the portal
   * with a 403 and nothing to render.
   * @returns Envelope_UserOut_ Successful Response
   * @throws ApiError
   */
  public me(): CancelablePromise<Envelope_UserOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/auth/me',
    });
  }
  /**
   * Change your password
   * Also the first-login change, which is why it is IdentityDep.
   *
   * The response carries fresh cookies: every session is revoked, including
   * this one, and a new one issued. A client that ignores Set-Cookie will
   * find itself signed out, which is the correct outcome for a client that
   * ignores Set-Cookie.
   * @returns Envelope_SignedIn_ Successful Response
   * @throws ApiError
   */
  public changePassword({
    requestBody,
  }: {
    requestBody: PasswordChangeIn,
  }): CancelablePromise<Envelope_SignedIn_> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/password',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Set a new password from a reset link
   * No session is issued here, on purpose.
   *
   * Whoever followed the link proved they can read the mailbox, which is not
   * the same as proving they are the account holder. They sign in afterwards,
   * with the password they just chose.
   * @returns extraschool_api__api__envelope__Envelope_Acknowledged___1 Successful Response
   * @throws ApiError
   */
  public confirmReset({
    requestBody,
  }: {
    requestBody: ResetConfirmIn,
  }): CancelablePromise<extraschool_api__api__envelope__Envelope_Acknowledged___1> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/reset/confirm',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
  /**
   * Ask for a password-reset link
   * 202 whatever happens.
   *
   * Unknown address, disabled account, throttled, sent: one answer. Any
   * difference -- status, wording, even a measurably different latency -- turns
   * this into a way to ask whether a given person has an account here. They
   * are children's teachers and organisers; that is not a question to answer.
   * @returns extraschool_api__api__envelope__Envelope_Acknowledged___1 Successful Response
   * @throws ApiError
   */
  public requestReset({
    requestBody,
  }: {
    requestBody: ResetRequestIn,
  }): CancelablePromise<extraschool_api__api__envelope__Envelope_Acknowledged___1> {
    return this.httpRequest.request({
      method: 'POST',
      url: '/api/auth/reset/request',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
