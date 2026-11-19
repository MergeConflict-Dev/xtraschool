/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * What a level of the tree means.
 *
 * One value per level of the tree PT-006 builds: State → School → Class →
 * Section, which is how the sheets physically arrive -- a coordinator
 * hands over one school's bundle, sorted by class and section. The column
 * is a label rather than a structure: nothing here enforces that a class
 * sits under a school, so a hand-made State → Class tree from before the
 * importer still reads correctly.
 */
export type FolderKind = 'state' | 'school' | 'class' | 'section';
