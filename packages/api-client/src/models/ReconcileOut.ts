/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { ClassTallyOut } from './ClassTallyOut';
import type { CoordinatorTallyOut } from './CoordinatorTallyOut';
import type { SchoolTallyOut } from './SchoolTallyOut';
export type ReconcileOut = {
  by_class: Array<ClassTallyOut>;
  by_coordinator: Array<CoordinatorTallyOut>;
  by_school: Array<SchoolTallyOut>;
  duplicates: number;
  missing: number;
  no_code: number;
  received: number;
  students: number;
  unknown: number;
};
