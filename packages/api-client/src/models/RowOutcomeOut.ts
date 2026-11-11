/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
export type RowOutcomeOut = {
  action: 'added' | 'updated' | 'unchanged' | 'rejected';
  reason?: (string | null);
  row: number;
  word: string;
};
