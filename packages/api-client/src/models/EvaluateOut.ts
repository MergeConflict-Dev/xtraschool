/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CountsOut } from './CountsOut';
import type { EstimateOut } from './EstimateOut';
import type { QuoteOut } from './QuoteOut';
import type { RunOut } from './RunOut';
export type EvaluateOut = {
  batch_size: number;
  batch_sizes: Array<number>;
  cap_usd: string;
  counts: CountsOut;
  inr_per_usd: string;
  model: string;
  page_usd: string;
  pending: QuoteOut;
  provider: string;
  runs: Array<RunOut>;
  spent_usd: string;
  stale: QuoteOut;
  stand_in: boolean;
  to_mark: EstimateOut;
  unmarked_classes: Array<string>;
};
