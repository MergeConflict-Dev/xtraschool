/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { FolderKind } from './FolderKind';
/**
 * The same folder, carrying its children.
 *
 * Nested rather than flat-with-parent-ids because the sidebar renders a
 * tree, and a client that had to assemble one would reimplement
 * `to_tree` in TypeScript.
 */
export type FolderNode = {
  children?: Array<FolderNode>;
  depth: number;
  id: string;
  kind: FolderKind;
  name: string;
  parent_id?: (string | null);
  students?: number;
};
