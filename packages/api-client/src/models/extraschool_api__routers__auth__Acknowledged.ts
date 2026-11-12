/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * A body for endpoints that have nothing to say.
 *
 * 204 would be the usual answer, but it forbids a body and the envelope is
 * the API's one response shape. One empty-ish object everywhere beats two
 * shapes a client has to branch on.
 */
export type extraschool_api__routers__auth__Acknowledged = {
  ok?: boolean;
};
