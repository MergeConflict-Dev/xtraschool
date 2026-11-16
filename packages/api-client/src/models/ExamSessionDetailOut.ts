/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { ExaminerBriefOut } from './ExaminerBriefOut';
import type { ExamSessionWordOut } from './ExamSessionWordOut';
export type ExamSessionDetailOut = {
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
  words_asked: Array<ExamSessionWordOut>;
};
