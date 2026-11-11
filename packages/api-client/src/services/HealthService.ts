/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Envelope_Health_ } from '../models/Envelope_Health_';
import type { Envelope_Readiness_ } from '../models/Envelope_Readiness_';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class HealthService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * Liveness
   * @returns Envelope_Health_ Successful Response
   * @throws ApiError
   */
  public health(): CancelablePromise<Envelope_Health_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/health',
    });
  }
  /**
   * Readiness
   * @returns Envelope_Readiness_ Successful Response
   * @throws ApiError
   */
  public ready(): CancelablePromise<Envelope_Readiness_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/ready',
    });
  }
}
