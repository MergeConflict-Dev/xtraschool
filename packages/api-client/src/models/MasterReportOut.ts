/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { MasterRowOut } from './MasterRowOut';
import type { MasterSampleOut } from './MasterSampleOut';
export type MasterReportOut = {
  added: number;
  dry_run: boolean;
  folders_added: number;
  not_in_file: number;
  rejected: number;
  rematched: number;
  rows: Array<MasterRowOut>;
  rows_truncated: boolean;
  sample?: Array<MasterSampleOut>;
  sheet: string;
  sheets: Array<string>;
  unchanged: number;
  updated: number;
  warnings: number;
};
