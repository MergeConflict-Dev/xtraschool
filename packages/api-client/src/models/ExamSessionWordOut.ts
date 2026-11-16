/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * A word as it was asked.
 *
 * `word` is the text the laptop read out, not a lookup against the list as
 * it stands now: an organiser fixing a typo three weeks later must not
 * change what the transcript says was asked. `word_id` is nullable for the
 * same reason -- the word may since have been withdrawn.
 */
export type ExamSessionWordOut = {
  asked_at: string;
  level: number;
  plays: number;
  seq: number;
  sync_version: (number | null);
  word: string;
  word_id: (string | null);
};
