/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * A word as sync delivers it.
 *
 * `audio_url` is null until PT-039 generates the clips and SH-017 wires up
 * signed URLs. The field exists now because the client already reads it,
 * and a null is what the contract says "no recording yet" looks like --
 * the desktop app falls back to speech synthesis on exactly that.
 */
export type SyncWordOut = {
  audio_hash: (string | null);
  audio_url: (string | null);
  class_number: (number | null);
  id: string;
  level: number;
  meaning: (string | null);
  phonetic: (string | null);
  scope: string;
  updated_at: string;
  version: number;
  word: string;
};
