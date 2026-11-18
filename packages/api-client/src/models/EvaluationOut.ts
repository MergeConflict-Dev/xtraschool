/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { EvaluationStatus } from './EvaluationStatus';
import type { Module } from './Module';
export type EvaluationOut = {
  archived_at?: (string | null);
  created_at: string;
  description?: (string | null);
  finalised_at?: (string | null);
  id: string;
  module: Module;
  name: string;
  pinned?: boolean;
  status: EvaluationStatus;
  theme?: (string | null);
  year: number;
};
