/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Role } from './Role';
export type UserOut = {
  email: string;
  id: string;
  last_login_at?: (string | null);
  must_change_password: boolean;
  name: string;
  roles?: Array<Role>;
};
