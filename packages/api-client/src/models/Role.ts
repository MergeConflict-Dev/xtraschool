/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * The roles. Stored as text, so never rename one.
 *
 * Four are given to people on the portal: Admin, Organiser, Evaluator,
 * Viewer. Examiner is the desktop app's, given by its own sign-in and never
 * from the users screen. Judge was dropped on 2026-11-20 at the client's
 * request -- an Evaluator already does the human check it existed for --
 * and migration 0021 moved its grants to Viewer.
 */
export type Role = 'admin' | 'organiser' | 'evaluator' | 'viewer' | 'examiner';
