/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { SyncWordOut } from './SyncWordOut';
export type SyncDeltaOut = {
  deleted: Array<string>;
  has_more: boolean;
  server_version: number;
  words: Array<SyncWordOut>;
};
