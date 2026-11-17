/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Scope } from './Scope';
/**
 * Every field optional, and `None` means "clear it" only for `meaning`.
 *
 * `extra="forbid"` so a misspelled field name is a 422 rather than a silent
 * no-op save — which, because the trigger bumps `version` on any UPDATE,
 * would also tell every examiner to re-download a word that did not change.
 */
export type WordPatch = {
  class_number?: (number | null);
  level?: (number | null);
  meaning?: (string | null);
  phonetic?: (string | null);
  scope?: (Scope | null);
  word?: (string | null);
};
