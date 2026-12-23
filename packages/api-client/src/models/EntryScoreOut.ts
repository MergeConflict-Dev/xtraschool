/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type EntryScoreOut = {
  checked: boolean;
  class_label: string;
  decision?: (string | null);
  entry_id: string;
  flags: Array<string>;
  marked_version: (number | null);
  out_of: (number | null);
  paper: (string | null);
  reg_no: string;
  school: string;
  sheets: number;
  state: 'pending' | 'waiting' | 'scored' | 'stale' | 'no_paper' | 'duplicate';
  student: string;
  total: (string | null);
};
