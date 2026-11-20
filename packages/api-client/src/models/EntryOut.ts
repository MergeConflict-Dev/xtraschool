/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { OtherEntryOut } from './OtherEntryOut';
import type { PageOut } from './PageOut';
import type { StudentRef } from './StudentRef';
export type EntryOut = {
  batch_id: string;
  created_at: string;
  duplicate: boolean;
  filename: string;
  id: string;
  others: Array<OtherEntryOut>;
  pages: Array<PageOut>;
  sheet_count: number;
  student: StudentRef;
};
