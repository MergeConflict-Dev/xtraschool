/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { KpisOut } from './KpisOut';
import type { OptionsOut } from './OptionsOut';
import type { ReportRowOut } from './ReportRowOut';
export type ReportOut = {
  kpis: KpisOut;
  not_marked: number;
  options: OptionsOut;
  page_size: number;
  pdf_row_limit: number;
  rows: Array<ReportRowOut>;
  showing: string;
  tied_groups: number;
  total: number;
};
