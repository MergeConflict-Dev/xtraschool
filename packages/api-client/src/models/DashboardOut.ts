/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { ActivityOut } from './ActivityOut';
import type { AttentionOut } from './AttentionOut';
import type { ClassProgressOut } from './ClassProgressOut';
import type { RuleOut } from './RuleOut';
import type { SpendOut } from './SpendOut';
export type DashboardOut = {
  attention: AttentionOut;
  by_class: Array<ClassProgressOut>;
  checked: number;
  in_check: number;
  marked: number;
  received: number;
  recent: (Array<ActivityOut> | null);
  rule: RuleOut;
  spend: SpendOut;
  students: number;
};
