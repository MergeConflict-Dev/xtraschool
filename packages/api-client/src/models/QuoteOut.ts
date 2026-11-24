/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { EstimateOut } from './EstimateOut';
/**
 * Everything waiting, and the next batch of it.
 */
export type QuoteOut = {
  batches: number;
  cost_usd: string;
  entries: number;
  next_batch: EstimateOut;
  sheets: number;
};
