/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * What a level of the tree means.
 *
 * Two values because the tree PT-006 builds is two deep. The column is a
 * label rather than a structure: nothing here enforces that a class sits
 * under a state, because a contest that one day wants District in between
 * should not need a migration to say so.
 */
export type FolderKind = 'state' | 'class';
