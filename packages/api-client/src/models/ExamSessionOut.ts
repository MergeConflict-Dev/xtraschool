/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { ExaminerBriefOut } from './ExaminerBriefOut';
/**
 * One row of the report.
 */
export type ExamSessionOut = {
  device_id: string;
  duration_seconds: number;
  ended_at: string;
  examiner: ExaminerBriefOut;
  id: string;
  level_1: number;
  level_2: number;
  plays: number;
  scope: string;
  started_at: string;
  started_level: number;
  words: number;
};
