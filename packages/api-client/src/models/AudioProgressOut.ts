/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * Whether every word that is ever spoken aloud has its recording yet.
 *
 * Unfiltered, unlike the counts above the table, and that is the point:
 * the question it answers is "is the list ready to run a contest on",
 * and an answer narrowed to the filter would say yes while another
 * class was still being generated.
 */
export type AudioProgressOut = {
  done: boolean;
  never_played: number;
  pending: number;
  speakable: number;
  spoken: number;
};
