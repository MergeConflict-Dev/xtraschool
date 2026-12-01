/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { FailureOut } from './FailureOut';
import type { RunKind } from './RunKind';
export type RunOut = {
  cost_usd: string;
  failed: number;
  failures: Array<FailureOut>;
  finished_at: (string | null);
  folder: (string | null);
  id: string;
  kind: RunKind;
  last_progress_at: string;
  model: string;
  provider: string;
  quoted_usd: string;
  scored: number;
  sheets: number;
  stalled: boolean;
  started_at: string;
  started_by: (string | null);
  status: string;
  stop_reason: (string | null);
  total: number;
};
