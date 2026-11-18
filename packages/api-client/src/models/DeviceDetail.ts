/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * An examiner's laptop, as the admin screen sees it.
 *
 * Deliberately NOT named `DeviceOut`, for the same reason UserDetail is not
 * `UserOut`: examiner_auth already has a `DeviceOut`, and two schemas with
 * one name make FastAPI qualify both with their module path -- the client
 * then exports `extraschool_api__routers__users__DeviceOut` and the name a
 * consumer would import does not exist. It had already happened here;
 * test_conventions now fails on any qualified name rather than waiting for
 * somebody to notice a fourth time.
 */
export type DeviceDetail = {
  id: string;
  last_seen_at: string;
  name: string;
  platform: string;
  revoked_at?: (string | null);
};
