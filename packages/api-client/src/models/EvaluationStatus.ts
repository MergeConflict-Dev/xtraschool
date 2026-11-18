/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * Where a contest is in its life.
 *
 * Three, not four. A `draft` status was considered and left out: nothing
 * could move a contest off it until PT-006 loads a student master, and a
 * status with no exit is a trap rather than a state. PT-005 creates an
 * evaluation together with its master, so a contest is open from the
 * moment it exists.
 *
 * `archived` and `finalised` are different facts and both are needed.
 * Finalised means the marks are final and results may be published.
 * Archived means nobody is working on it any more -- which can be true of
 * a contest that was abandoned half way and never finalised at all.
 */
export type EvaluationStatus = 'open' | 'finalised' | 'archived';
