/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { ClassOptionOut } from './ClassOptionOut';
import type { PaperTabOut } from './PaperTabOut';
import type { ResultColumnOut } from './ResultColumnOut';
import type { ResultRowOut } from './ResultRowOut';
export type ResultsOut = {
  changed: number;
  classes: Array<ClassOptionOut>;
  columns: Array<ResultColumnOut>;
  flagged: number;
  not_marked: number;
  out_of: number;
  page_size: number;
  paper: (PaperTabOut | null);
  papers: Array<PaperTabOut>;
  rank_by: 'class' | 'state' | 'overall';
  rows: Array<ResultRowOut>;
  total: number;
  version: (number | null);
};
