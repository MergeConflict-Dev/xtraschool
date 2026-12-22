/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { EstimateOut } from './EstimateOut';
/**
 * What the AI has cost so far, and what the rest should cost.
 */
export type SpendOut = {
  inr_per_usd: string;
  spent_usd: string;
  stand_in: boolean;
  to_mark: EstimateOut;
};
