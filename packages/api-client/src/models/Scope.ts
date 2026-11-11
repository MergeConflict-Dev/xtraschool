/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * Which contest a word belongs to.
 *
 * `BOTH` is a value rather than the absence of one: a word used in both
 * contests is a deliberate editorial choice, and a NULL meaning "both"
 * would make `scope = 'national'` quietly miss every shared word.
 */
export type Scope = 'national' | 'state' | 'both';
