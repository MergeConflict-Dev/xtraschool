/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CardOut } from './CardOut';
import type { HistoryOut } from './HistoryOut';
import type { ReviewCriterionOut } from './ReviewCriterionOut';
export type ReviewOut = {
  ai_result_id: string;
  card: CardOut;
  confidence: (number | null);
  criteria: Array<ReviewCriterionOut>;
  history: Array<HistoryOut>;
  model: string;
  note: (string | null);
  paper: string;
  provider: string;
  reason: (string | null);
  version: number;
};
