/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { RowOutcomeOut } from './RowOutcomeOut';
export type ImportReportOut = {
  added: number;
  dry_run: boolean;
  rejected: number;
  rows: Array<RowOutcomeOut>;
  unchanged: number;
  updated: number;
};
