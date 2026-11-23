/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { CountsOut } from './CountsOut';
import type { EstimateOut } from './EstimateOut';
import type { RunOut } from './RunOut';
export type EvaluateOut = {
  cap_usd: string;
  counts: CountsOut;
  model: string;
  pending: EstimateOut;
  provider: string;
  runs: Array<RunOut>;
  stale: EstimateOut;
  stand_in: boolean;
  unmarked_classes: Array<string>;
};
