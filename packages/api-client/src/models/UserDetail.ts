/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { GrantOut } from './GrantOut';
/**
 * A user as the admin screen sees them: status, dates and grants.
 *
 * Deliberately NOT named `UserOut`. `auth.UserOut` already exists for the
 * signed-in user, and two schemas with one name make FastAPI qualify both
 * with their module path -- the generated client ends up exporting
 * `extraschool_api__routers__users__UserOut`, and the name every consumer
 * imports disappears. Found by regenerating the client, which is what the
 * drift check is for.
 */
export type UserDetail = {
  created_at: string;
  email: string;
  grants?: Array<GrantOut>;
  id: string;
  is_active: boolean;
  last_login_at?: (string | null);
  must_change_password: boolean;
  name: string;
};
