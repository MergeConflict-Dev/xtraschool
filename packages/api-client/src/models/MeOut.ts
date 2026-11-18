/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { DeviceOut } from './DeviceOut';
import type { ExaminerOut } from './ExaminerOut';
/**
 * The examiner and the device this token belongs to.
 *
 * The device is here because the desktop app shows "signed in on
 * DESKTOP-HALL" and because an examiner who has been signed out remotely
 * should be able to see which machine the organiser revoked. Found by
 * running contract.test.ts against this API: the client reads
 * `me.device.name`, and an answer without it is a crash on their laptop
 * rather than a failing test here.
 */
export type MeOut = {
  device: DeviceOut;
  examiner: ExaminerOut;
};
