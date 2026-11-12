/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { SessionWordIn } from './SessionWordIn';
export type SessionUploadIn = {
  device_id: string;
  ended_at: string;
  id: string;
  scope: 'national' | 'state' | 'both';
  started_at: string;
  started_level: 1 | 2;
  words: Array<SessionWordIn>;
};
