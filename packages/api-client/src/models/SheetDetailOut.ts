/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { StudentRef } from './StudentRef';
export type SheetDetailOut = {
  batch_id: string;
  created_at: string;
  entry_id: (string | null);
  filename: string;
  id: string;
  image_url: string;
  joined_by: (string | null);
  page_number: number;
  previous_student: (StudentRef | null);
  qr_text: (string | null);
  reading: string;
  reg_no: (string | null);
};
