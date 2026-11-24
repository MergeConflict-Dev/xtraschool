/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type CardOut = {
  ai_flags: Array<string>;
  ai_total: string;
  class_label: string;
  entry_id: string;
  final_total: string;
  out_of: number;
  rank: number;
  rank_in: string;
  reg_no: string;
  school: string;
  sheets: number;
  state: string;
  status: 'to_check' | 'checked' | 'flagged' | 'confirmed' | 'outside';
  student: string;
  why: Array<'top' | 'ai_flag' | 'sample'>;
};
