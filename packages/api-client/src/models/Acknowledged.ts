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
 *
 * Here rather than in a router because it was in two of them, identically,
 * and FastAPI resolves a name clash by qualifying BOTH schemas with their
 * module paths -- so the generated client exported
 * `extraschool_api__routers__auth__Acknowledged` and no clean name existed
 * for either. Found by the guard in test_conventions.
 */
export type Acknowledged = {
  ok?: boolean;
};
