/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * Just enough of the examiner to render a row.
 *
 * Not `UserOut`: that carries roles and `must_change_password`, which are
 * account administration and have no business travelling with a report a
 * Viewer is allowed to read.
 */
export type ExaminerBriefOut = {
  email: string;
  id: string;
  name: string;
};
