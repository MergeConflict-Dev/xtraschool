/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Scope } from './Scope';
export type WordOut = {
  audio_hash?: (string | null);
  audio_url?: (string | null);
  class_number?: (number | null);
  created_at: string;
  has_audio: boolean;
  id: string;
  level: number;
  meaning: (string | null);
  phonetic?: (string | null);
  scope: Scope;
  updated_at: string;
  version: number;
  word: string;
};
