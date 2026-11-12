/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * The policy, not a report of what happened.
 *
 * An address with no account gets the same numbers as one that was just
 * sent a code. Anything else — a different body, a different status, a
 * measurably different latency — makes this a way of asking whether a
 * particular teacher has an account here.
 */
export type RequestCodeOut = {
  expires_in: number;
  resend_in: number;
};
