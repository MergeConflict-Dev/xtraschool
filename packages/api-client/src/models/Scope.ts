/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * Which contest a word belongs to.
 *
 * There were three values. A word used to be able to belong to both
 * contests, which made sense while the list was one undivided pool; the
 * bank is now split -- every Level 1 word is a state word, and Level 2 is
 * halved between the two -- so a word belongs to one contest or the other
 * and 'both' would mean a word drawn into a round it was not written for.
 *
 * Migration 0012 converted every row and 0013 stopped new ones being
 * written.
 */
export type Scope = 'national' | 'state';
